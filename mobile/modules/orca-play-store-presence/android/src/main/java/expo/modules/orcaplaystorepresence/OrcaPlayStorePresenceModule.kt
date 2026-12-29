package expo.modules.orcaplaystorepresence

import android.content.pm.PackageManager
import android.os.Build
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.install.model.UpdateAvailability
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val PLAY_STORE_PACKAGE = "com.android.vending"

class OrcaPlayStorePresenceModule : Module() {
  private val playUpdateLock = Any()
  private var playUpdateInFlight = false
  private var pendingPlayUpdatePromise: Promise? = null

  private fun requestAvailablePlayUpdateVersionCode(promise: Promise) {
    val context = appContext.reactContext
    if (context == null) {
      promise.reject("ERR_PLAY_UPDATE", "The app is not active.", null)
      return
    }
    val superseded: Promise?
    val shouldStart: Boolean
    synchronized(playUpdateLock) {
      superseded = pendingPlayUpdatePromise
      pendingPlayUpdatePromise = promise
      shouldStart = !playUpdateInFlight
      if (shouldStart) {
        playUpdateInFlight = true
      }
    }
    superseded?.reject(
      "ERR_PLAY_UPDATE_SUPERSEDED",
      "Superseded by a newer Play update check.",
      null
    )
    if (!shouldStart) {
      return
    }
    try {
      AppUpdateManagerFactory.create(context).appUpdateInfo.addOnCompleteListener { task ->
        val current =
          synchronized(playUpdateLock) {
            playUpdateInFlight = false
            val target = pendingPlayUpdatePromise
            pendingPlayUpdatePromise = null
            target
          }
        if (current == null) {
          return@addOnCompleteListener
        }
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
      val current =
        synchronized(playUpdateLock) {
          playUpdateInFlight = false
          val target = pendingPlayUpdatePromise
          pendingPlayUpdatePromise = null
          target
        }
      current?.reject("ERR_PLAY_UPDATE", error.message, error)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("OrcaPlayStorePresence")

    OnDestroy {
      synchronized(playUpdateLock) {
        playUpdateInFlight = false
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
