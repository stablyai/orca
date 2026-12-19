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
private const val MAX_EXITS = 8
private const val PREFERENCES = "orca-crash-capture"
private const val LAST_EXIT_SEEN = "lastExitSeen"
private const val JS_ERROR_CLASS = "com.facebook.react.common.JavascriptException"

internal object NativeCrashLog {
  private fun file(context: Context) = File(context.filesDir, "orca-native-crash.json")

  // The JS handler already saved a fatal JS error, with JS frames; this would repeat it as native ones.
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
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
      try {
        if (!isJsError(throwable)) {
          val entry = describe(thread, throwable).putBuild(build)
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
      try {
        exitsSinceLastAsked(context).forEach { entries.put(it) }
      } catch (_: Exception) {
        // The saved exception above is already out of its file; it must still be handed over.
      }
    }
    return entries.toString()
  }

  @androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
  private fun exitsSinceLastAsked(context: Context): List<JSONObject> {
    val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    // Android keeps exits from before this version was installed; the first ask only marks the place.
    val lastSeen = preferences.getLong(LAST_EXIT_SEEN, -1)
    val asked = System.currentTimeMillis()
    val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
    // Every record Android kept (0): a WebView's sandboxed renderers are filed under this package too,
    // and the app outlives their deaths. Only the app's own process closing is a crash to report.
    val exits = manager?.getHistoricalProcessExitReasons(context.packageName, 0, 0) ?: return emptyList()
    // Marked only once the history was read: a failed query leaves these exits for the next launch.
    preferences.edit().putLong(LAST_EXIT_SEEN, asked).apply()
    if (lastSeen < 0) return emptyList()
    return exits
      .filter { it.timestamp > lastSeen && it.processName == context.packageName }
      .take(MAX_EXITS)
      .mapNotNull { exit ->
        val build = exit.processStateSummary?.let { String(it) } ?: ""
        when (exit.reason) {
          // No tombstone: it holds memory, which can hold what the user typed.
          ApplicationExitInfo.REASON_CRASH_NATIVE ->
            JSONObject().put("kind", "native").put("name", "signal ${exit.status}")
              .put("message", exit.description ?: "").putBuild(build)
          ApplicationExitInfo.REASON_ANR ->
            JSONObject().put("kind", "anr").put("name", "ANR")
              .put("message", exit.description ?: "").put("stack", mainThreadFrames(exit))
              .putBuild(build)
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
