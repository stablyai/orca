package expo.modules.orcacrashcapture

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

// The report keeps 4,000 characters of a stack, about this many frames.
private const val MAX_FRAMES = 40
private const val MAX_EXITS = 5
private const val PREFERENCES = "orca-crash-capture"
private const val LAST_EXIT_SEEN = "lastExitSeen"
// "java:<seq>" for a saved exception; "exit:<timestamp>:<seq of the last exception listed before it>".
private const val JAVA_ACK = "java"
private const val EXIT_ACK = "exit"
private const val MAX_SAVED = 3
private const val JS_ERROR_CLASS = "com.facebook.react.common.JavascriptException"

internal object NativeCrashLog {
  // The crash handler and an acknowledgement both rewrite the spool, on different threads.
  private val spoolLock = ReentrantLock()

  // Not backed up or copied to a new phone: the entry is not redacted until JS turns it into a report.
  private fun file(context: Context) = File(context.noBackupFilesDir, "orca-native-crash.json")

  // The JS handler normally saved a fatal JS error already, with JS frames; the reader drops this one then.
  private fun isJsError(throwable: Throwable): Boolean =
    generateSequence(throwable) { it.cause }.take(8).any { it.javaClass.name == JS_ERROR_CLASS }

  // "0.0.40 212": the build that is running, which is not the one that later reads the crash.
  private fun runningBuild(context: Context): String =
    try {
      val info = context.packageManager.getPackageInfo(context.packageName, 0)
      @Suppress("DEPRECATION")
      val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else info.versionCode.toLong()
      "${info.versionName} $code"
    } catch (_: Exception) {
      ""
    }

  private fun JSONObject.putBuild(build: String): JSONObject {
    val parts = build.split(' ')
    return if (parts.size == 2) put("appVersion", parts[0]).put("appBuild", parts[1]) else this
  }

  /** Saves an uncaught exception before the process dies, then lets Android end it as usual. */
  fun install(context: Context) {
    val build = runningBuild(context)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      try {
        // Android hands this back with the process's exit record, for native crashes and ANRs.
        (context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager)
          ?.setProcessStateSummary(build.toByteArray())
      } catch (_: Exception) {
        // The exit record then carries no build, and the report names the build that reads it.
      }
    }
    try {
      // Android keeps exits from before this version was installed; only later ones are this module's to report.
      val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
      if (!preferences.contains(LAST_EXIT_SEEN)) {
        // Written before this returns: a crash moments later must find it on disk at the next launch.
        preferences.edit().putLong(LAST_EXIT_SEEN, System.currentTimeMillis()).commit()
      }
    } catch (_: Exception) {
      // Without the mark no exit is reported; an exception is still saved below.
    }
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
      try {
        val entry = describe(thread, throwable).putBuild(build)
        entry.put("at", System.currentTimeMillis())
        if (isJsError(throwable)) entry.put("jsError", true)
        // Not for long: an acknowledgement in flight on another thread must not hold up a dying process.
        val locked =
          try {
            spoolLock.tryLock(250, TimeUnit.MILLISECONDS)
          } catch (_: InterruptedException) {
            // The crashing thread was interrupted; its crash is saved all the same.
            Thread.currentThread().interrupt()
            false
          }
        try {
          // Beside the ones still waiting to be read, so neither an unread crash nor this one is given up.
          val waiting = savedExceptions(context).orEmpty().takeLast(MAX_SAVED - 1)
          // Its place in the queue: later than every entry waiting, and than any already acknowledged.
          val seq = maxOf(System.currentTimeMillis(), (waiting.maxOfOrNull { it.optLong("seq") } ?: 0) + 1)
          entry.put("seq", seq).put("ack", "$JAVA_ACK:$seq")
          replaceSpool(context, waiting + entry)
        } finally {
          if (locked) spoolLock.unlock()
        }
      } catch (_: Throwable) {
        // Saving must never replace the crash being saved.
      }
      previous?.uncaughtException(thread, throwable)
    }
  }

  private fun describe(thread: Thread, throwable: Throwable): JSONObject {
    val causes = generateSequence(throwable) { it.cause }.take(8).toList()
    val root = causes.last()
    val frames = mutableListOf<String>()
    // The root cause first: the frame cap must cut the wrappers, not the cause.
    for (cause in causes.asReversed()) {
      // Class names only: a message is free text, and the root's is sent on its own, redacted.
      if (cause !== root) frames.add("Wrapped by: ${cause.javaClass.name}")
      cause.stackTrace.forEach { frames.add("at $it") }
    }
    return JSONObject()
      .put("kind", "java")
      .put("name", root.javaClass.name)
      .put("message", root.message?.lineSequence()?.firstOrNull() ?: "")
      .put("stack", frames.take(MAX_FRAMES).joinToString("\n"))
      // A pool names its threads after what they serve, such as a URL; keep only the leading word.
      .put("thread", thread.name.takeWhile { it.isLetterOrDigit() || it == '-' || it == '_' })
  }

  // Whole or not at all: a write that fails halfway must not cost the entries already waiting.
  private fun replaceSpool(context: Context, entries: List<JSONObject>) {
    val saved = file(context)
    val next = File(saved.parentFile, "${saved.name}.next")
    if (entries.isEmpty()) {
      saved.delete()
      next.delete()
      return
    }
    try {
      next.writeText(JSONArray(entries).toString())
      if (!next.renameTo(saved)) throw java.io.IOException("could not replace the crash spool")
    } finally {
      next.delete()
    }
  }

  // The exceptions saved and not yet acknowledged, oldest first. A file that is not JSON is dropped;
  // null when it could not be read just now, which is not the same as empty.
  private fun savedExceptions(context: Context): List<JSONObject>? {
    val saved = file(context)
    if (!saved.exists()) return emptyList()
    return try {
      val parsed = JSONArray(saved.readText())
      (0 until parsed.length()).mapNotNull { parsed.optJSONObject(it) }
    } catch (_: org.json.JSONException) {
      saved.delete()
      emptyList()
    } catch (_: Exception) {
      // Such as out of file handles: left for a later read.
      null
    }
  }

  /**
   * The saved exceptions, then the native crashes and ANRs Android recorded, oldest first. Nothing is
   * removed: each entry carries the `ack` that [acknowledge] takes once its report is saved.
   */
  fun pending(context: Context): String {
    val exceptions = savedExceptions(context).orEmpty()
    val entries = JSONArray(exceptions)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      try {
        // An exit's ack also covers the exceptions listed before it, and no later one.
        val listed = exceptions.maxOfOrNull { it.optLong("seq") } ?: 0
        unseenExits(context).forEach { entries.put(it.put("ack", "${it.getString("ack")}:$listed")) }
      } catch (_: Exception) {
        // The saved exceptions above must still be handed over.
      }
    }
    return entries.toString()
  }

  /** Forgets the entry with this `ack` and every entry [pending] listed before it. */
  fun acknowledge(context: Context, ack: String) {
    val parts = ack.split(':')
    val exitSeen = if (parts[0] == EXIT_ACK) parts.getOrNull(1)?.toLongOrNull() else null
    if (exitSeen == null && parts[0] != JAVA_ACK) return
    val savedThrough = parts.getOrNull(if (exitSeen == null) 1 else 2)?.toLongOrNull() ?: return
    spoolLock.withLock {
      // By its place in the queue: a crash saved since the listing is not this ack's to forget.
      // An unreadable spool is left as it is; its entries are listed again later.
      savedExceptions(context)?.let { saved ->
        replaceSpool(context, saved.filter { it.optLong("seq") > savedThrough })
      }
    }
    if (exitSeen == null) return
    val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    if (exitSeen > preferences.getLong(LAST_EXIT_SEEN, -1)) {
      preferences.edit().putLong(LAST_EXIT_SEEN, exitSeen).apply()
    }
  }

  @androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
  private fun unseenExits(context: Context): List<JSONObject> {
    val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    // Set when capture was installed; without it there is no telling old history from new.
    val lastSeen = preferences.getLong(LAST_EXIT_SEEN, -1)
    if (lastSeen < 0) return emptyList()
    val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
    // Every record Android kept (0): a WebView's sandboxed renderers are filed under this package too,
    // and the app outlives their deaths. Only the app's own process closing is a crash to report.
    val exits = manager?.getHistoricalProcessExitReasons(context.packageName, 0, 0) ?: return emptyList()
    return exits
      .filter {
        it.timestamp > lastSeen && it.processName == context.packageName &&
          (it.reason == ApplicationExitInfo.REASON_CRASH_NATIVE || it.reason == ApplicationExitInfo.REASON_ANR)
      }
      // Oldest first, so an ack marks everything up to it as seen and the rest comes back next time.
      .sortedBy { it.timestamp }
      .take(MAX_EXITS)
      .map { exit ->
        val build = exit.processStateSummary?.let { String(it) } ?: ""
        val entry =
          if (exit.reason == ApplicationExitInfo.REASON_ANR) {
            JSONObject().put("kind", "anr").put("name", "ANR").put("stack", mainThreadFrames(exit))
          } else {
            JSONObject().put("kind", "native").put("name", "signal ${exit.status}")
              .put("stack", signalFrames(exit))
          }
        entry.put("message", exit.description ?: "").put("at", exit.timestamp)
          .put("ack", "$EXIT_ACK:${exit.timestamp}").putBuild(build)
      }
  }

  @androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
  private fun signalFrames(exit: ApplicationExitInfo): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return ""
    return try {
      exit.traceInputStream?.use { nativeSignalFrames(it, MAX_FRAMES) } ?: ""
    } catch (_: Exception) {
      // A missing, truncated or unrecognized trace still leaves the signal to report.
      ""
    }
  }

  // The trace lists every thread with its locks and registers; only the main thread's frames are kept.
  @androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
  private fun mainThreadFrames(exit: ApplicationExitInfo): String =
    try {
      exit.traceInputStream?.bufferedReader()?.useLines { lines ->
        lines.dropWhile { !it.startsWith("\"main\" ") }.drop(1)
          .takeWhile { it.isNotBlank() }
          .map { it.trim() }
          .filter { it.startsWith("at ") || it.startsWith("native: ") }
          // A library by name, not by path: the report redacts anything shaped like a path.
          .map { it.replace(Regex("/\\S*/"), "") }
          .take(MAX_FRAMES)
          .joinToString("\n")
      } ?: ""
    } catch (_: Exception) {
      ""
    }
}
