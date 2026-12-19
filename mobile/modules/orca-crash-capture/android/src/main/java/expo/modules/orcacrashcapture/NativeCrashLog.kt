package expo.modules.orcacrashcapture

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

// The report keeps 4,000 characters of a stack, about this many frames.
private const val MAX_FRAMES = 40
private const val MAX_EXITS = 5
private const val PREFERENCES = "orca-crash-capture"
private const val LAST_EXIT_SEEN = "lastExitSeen"
private const val JAVA_ACK = "java"
private const val EXIT_ACK = "exit:"
private const val JS_ERROR_CLASS = "com.facebook.react.common.JavascriptException"

internal object NativeCrashLog {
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
        preferences.edit().putLong(LAST_EXIT_SEEN, System.currentTimeMillis()).apply()
      }
    } catch (_: Exception) {
      // Without the mark no exit is reported; an exception is still saved below.
    }
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
      try {
        val entry = describe(thread, throwable).putBuild(build)
          .put("at", System.currentTimeMillis()).put("ack", JAVA_ACK)
        val jsError = isJsError(throwable)
        if (jsError) entry.put("jsError", true)
        // One slot: a crash still waiting to be read is not given up for a JS fatal that JS saves itself.
        if (!jsError || !file(context).exists()) {
          file(context).writeText(JSONArray().put(entry).toString())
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

  /**
   * The saved exception, then the native crashes and ANRs Android recorded, oldest first. Nothing is
   * removed: each entry carries the `ack` that [acknowledge] takes once its report is saved.
   */
  fun pending(context: Context): String {
    val entries = JSONArray()
    val saved = file(context)
    if (saved.exists()) {
      try {
        val parsed = JSONArray(saved.readText())
        for (index in 0 until parsed.length()) entries.put(parsed.get(index))
      } catch (_: Exception) {
        // A write cut short by the crash it was saving: there is nothing to hand over.
        saved.delete()
      }
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      try {
        unseenExits(context).forEach { entries.put(it) }
      } catch (_: Exception) {
        // The saved exception above must still be handed over.
      }
    }
    return entries.toString()
  }

  /** Forgets the entry with this `ack` and every entry [pending] listed before it. */
  fun acknowledge(context: Context, ack: String) {
    // The saved exception comes first, so any ack covers it.
    file(context).delete()
    val seen = ack.removePrefix(EXIT_ACK).takeIf { ack.startsWith(EXIT_ACK) }?.toLongOrNull() ?: return
    val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    if (seen > preferences.getLong(LAST_EXIT_SEEN, -1)) {
      preferences.edit().putLong(LAST_EXIT_SEEN, seen).apply()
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
            // No tombstone: it holds memory, which can hold what the user typed.
            JSONObject().put("kind", "native").put("name", "signal ${exit.status}")
          }
        entry.put("message", exit.description ?: "").put("at", exit.timestamp)
          .put("ack", "$EXIT_ACK${exit.timestamp}").putBuild(build)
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
