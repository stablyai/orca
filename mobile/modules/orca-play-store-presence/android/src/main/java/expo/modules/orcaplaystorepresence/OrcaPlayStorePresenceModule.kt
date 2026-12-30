package expo.modules.orcaplaystorepresence

import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.install.model.UpdateAvailability
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val PLAY_STORE_PACKAGE = "com.android.vending"
private const val PLAY_UPDATE_STALE_MS = 15_000L
private const val MAX_UNRESOLVED_PLAY_TASKS = 3

class OrcaPlayStorePresenceModule : Module() {
  private val playUpdateLock = Any()
  private var nextPlayUpdateGeneration = 0L
  private var playUpdateInFlightGeneration = 0L
  private var playUpdateStartedAtMs = 0L
  private var unresolvedPlayUpdateTasks = 0
  private var pendingPlayUpdatePromise: Promise? = null

  private fun finishPlayUpdateTask(generation: Long): Promise? =
    synchronized(playUpdateLock) {
      unresolvedPlayUpdateTasks = (unresolvedPlayUpdateTasks - 1).coerceAtLeast(0)
      if (generation != playUpdateInFlightGeneration) {
        null
      } else {
        playUpdateInFlightGeneration = 0L
        playUpdateStartedAtMs = 0L
        val target = pendingPlayUpdatePromise
        pendingPlayUpdatePromise = null
        target
      }
    }

  private fun requestAvailablePlayUpdateVersionCode(promise: Promise) {
    val context = appContext.reactContext
    if (context == null) {
      promise.reject("ERR_PLAY_UPDATE", "The app is not active.", null)
      return
    }
    val nowMs = SystemClock.elapsedRealtime()
    val superseded: Promise?
    var startedGeneration = 0L
    var capReached = false
    synchronized(playUpdateLock) {
      val activeIsFresh =
        playUpdateInFlightGeneration != 0L && (nowMs - playUpdateStartedAtMs) < PLAY_UPDATE_STALE_MS
      superseded = pendingPlayUpdatePromise
      if (activeIsFresh) {
        pendingPlayUpdatePromise = promise
      } else if (unresolvedPlayUpdateTasks >= MAX_UNRESOLVED_PLAY_TASKS) {
        pendingPlayUpdatePromise = null
        playUpdateInFlightGeneration = 0L
        playUpdateStartedAtMs = 0L
        capReached = true
      } else {
        startedGeneration = ++nextPlayUpdateGeneration
        playUpdateInFlightGeneration = startedGeneration
        playUpdateStartedAtMs = nowMs
        unresolvedPlayUpdateTasks += 1
        pendingPlayUpdatePromise = promise
      }
    }
    superseded?.reject(
      "ERR_PLAY_UPDATE_SUPERSEDED",
      "Superseded by a newer Play update check.",
      null
    )
    if (capReached) {
      promise.reject("ERR_PLAY_UPDATE", "Play update check already saturated.", null)
      return
    }
    val taskGeneration = startedGeneration
    if (taskGeneration == 0L) {
      return
    }
    try {
      AppUpdateManagerFactory.create(context).appUpdateInfo.addOnCompleteListener { task ->
        val current = finishPlayUpdateTask(taskGeneration) ?: return@addOnCompleteListener
        if (task.isSuccessful) {
          val info = task.result
          val available = info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE
          current.resolve(if (available) info.availableVersionCode() else null)
        } else {
          val error = task.exception
          current.reject("ERR_PLAY_UPDATE", error?.message ?: "Play update check failed.", error)
        }
      }
    } catch (error: Throwable) {
      finishPlayUpdateTask(taskGeneration)?.reject("ERR_PLAY_UPDATE", error.message, error)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("OrcaPlayStorePresence")

    OnDestroy {
      synchronized(playUpdateLock) {
        playUpdateInFlightGeneration = 0L
        playUpdateStartedAtMs = 0L
        unresolvedPlayUpdateTasks = 0
        pendingPlayUpdatePromise = null
      }
    }

    // Installed and enabled: a disabled Play Store cannot open the listing.
    Function("isPlayStoreInstalled") {
      val packageManager = appContext.reactContext?.packageManager ?: return@Function false
      try {
        @Suppress("DEPRECATION")
        packageManager.getApplicationInfo(PLAY_STORE_PACKAGE, 0).enabled
      } catch (_: PackageManager.NameNotFoundException) {
        false
      }
    }

    // Play updates the installs it made; anything else was sideloaded from GitHub Releases.
    Function("isInstalledByPlayStore") {
      val context = appContext.reactContext ?: return@Function false
      val packageManager = context.packageManager
      try {
        val installer =
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            packageManager.getInstallSourceInfo(context.packageName).installingPackageName
          } else {
            @Suppress("DEPRECATION")
            packageManager.getInstallerPackageName(context.packageName)
          }
        installer == PLAY_STORE_PACKAGE
      } catch (_: PackageManager.NameNotFoundException) {
        false
      }
    }

    // The newer versionCode Google Play offers, or null when up to date.
    AsyncFunction("getAvailablePlayUpdateVersionCode") { promise: Promise ->
      requestAvailablePlayUpdateVersionCode(promise)
    }
  }
}
