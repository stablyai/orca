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
private const val PREFERENCES = "orca-crash-capture"
private const val LAST_EXIT_SEEN = "lastExitSeen"
private const val JS_ERROR_CLASS = "com.facebook.react.common.JavascriptException"

internal object NativeCrashLog {
  private fun file(context: Context) = File(context.filesDir, "orca-native-crash.json")

  // The JS handler already saved a fatal JS error, with JS frames; this would repeat it as native ones.
  private fun isJsError(throwable: Throwable): Boolean =
    generateSequence(throwable) { it.cause }.take(8).any { it.javaClass.name == JS_ERROR_CLASS }

  /** Saves an uncaught exception before the process dies, then lets Android end it as usual. */
  fun install(context: Context) {
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
      try {
        if (!isJsError(throwable)) {
          file(context).writeText(JSONArray().put(describe(thread, throwable)).toString())
        }
      } catch (_: Throwable) {
        // Saving must never replace the crash being saved.
      }
      previous?.uncaughtException(thread, throwable)
    }
  }

  private fun describe(thread: Thread, throwable: Throwable): JSONObject {
    val root = generateSequence(throwable) { it.cause }.take(8).last()
    val frames = mutableListOf<String>()
    for (cause in generateSequence(throwable) { it.cause }.take(8)) {
      // Class names only: a message is free text, and the root's is sent on its own, redacted.
      if (cause !== throwable) frames.add("Caused by: ${cause.javaClass.name}")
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

  /** The saved exception, plus what Android recorded about native crashes and ANRs since last asked. */
  fun take(context: Context): String {
    val entries = JSONArray()
    val saved = file(context)
    if (saved.exists()) {
      try {
        val parsed = JSONArray(saved.readText())
        for (index in 0 until parsed.length()) entries.put(parsed.get(index))
      } catch (_: Exception) {
        // A write cut short by the crash it was saving.
      }
      saved.delete()
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      exitsSinceLastAsked(context).forEach { entries.put(it) }
    }
    return entries.toString()
  }

  @androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
  private fun exitsSinceLastAsked(context: Context): List<JSONObject> {
    val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    // Android keeps exits from before this version was installed; the first ask only marks the place.
    val lastSeen = preferences.getLong(LAST_EXIT_SEEN, -1)
    preferences.edit().putLong(LAST_EXIT_SEEN, System.currentTimeMillis()).apply()
    if (lastSeen < 0) return emptyList()
    val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
    val exits = manager?.getHistoricalProcessExitReasons(context.packageName, 0, 8) ?: return emptyList()
    return exits.filter { it.timestamp > lastSeen }.mapNotNull { exit ->
      when (exit.reason) {
        // No tombstone: it holds memory, which can hold what the user typed.
        ApplicationExitInfo.REASON_CRASH_NATIVE ->
          JSONObject().put("kind", "native").put("name", "signal ${exit.status}")
            .put("message", exit.description ?: "")
        ApplicationExitInfo.REASON_ANR ->
          JSONObject().put("kind", "anr").put("name", "ANR")
            .put("message", exit.description ?: "").put("stack", mainThreadFrames(exit))
        else -> null
      }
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
