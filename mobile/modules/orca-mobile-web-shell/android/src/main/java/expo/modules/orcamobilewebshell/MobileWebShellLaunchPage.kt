package expo.modules.orcamobilewebshell

import android.content.Context
import android.content.res.Configuration
import java.io.File
import java.util.UUID
import org.json.JSONObject

/** What a page is loaded with before its screen exists: the files, and the app's first answer when it is known. */
internal class MobileWebShellLaunch(
  val directory: String,
  val sessionId: String,
  val init: String?,
  /** The last picture taken shows what this launch opens. */
  val hasPicture: Boolean = false
)

/**
 * The page the next launch starts before any JavaScript runs, with the answer the app last gave it, so it can
 * draw at once. Taken once: only a launch that drew its page names it again, so a page that ends the app cannot
 * do so twice. The app sends its live answer as soon as it is up.
 */
internal object MobileWebShellLaunchPage {
  private const val FILE = "orca-launch-page.json"

  fun remember(context: Context, note: String?) {
    val file = File(context.filesDir, FILE)
    val parsed = note?.let(::JSONObject)
    // The picture shows chats and computers, so it is kept only while a launch may use it.
    if (parsed?.optBoolean("picture") != true) MobileWebShellLaunchPicture.forget(context)
    if (parsed == null) {
      file.delete()
      return
    }
    val kept = parsed.put("app", appBuild(context)).put("dark", systemDark(context))
    // Whole or not at all: the app can be ended halfway through a write.
    val next = File(context.filesDir, "$FILE.next")
    next.writeText(kept.toString())
    next.renameTo(file)
  }

  /** [fromIcon]: a launch from a notification or link opens another screen, which the app's answer is not for. */
  fun take(context: Context, fromIcon: Boolean): MobileWebShellLaunch? =
    read(context, fromIcon).also { if (it?.hasPicture != true) MobileWebShellLaunchPicture.forget(context) }

  private fun read(context: Context, fromIcon: Boolean): MobileWebShellLaunch? {
    val file = File(context.filesDir, FILE)
    val note = runCatching { JSONObject(file.readText()) }.getOrNull()
    // Gone before a page that could end the app starts.
    if (file.exists() && !file.delete()) return null
    val directory = note?.optString("directory")?.takeIf(String::isNotEmpty) ?: return null
    val init = note.optJSONObject("init")
    val sessionId = init?.optString("sessionId").orEmpty()
    // Another app version grants other things, and another system theme would flash.
    val current = fromIcon && isMobileWebShellSessionId(sessionId) &&
      note.optLong("app") == appBuild(context) && note.optBoolean("dark") == systemDark(context)
    if (init == null || !current) {
      return MobileWebShellLaunch(directory, UUID.randomUUID().toString(), null)
    }
    val sameTab = System.currentTimeMillis() <= note.optLong("tabUntil")
    if (!sameTab) init.optJSONObject("route")?.remove("params")
    return MobileWebShellLaunch(directory, sessionId, init.toString(), sameTab && note.optBoolean("picture"))
  }

  private fun appBuild(context: Context): Long =
    context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime

  private fun systemDark(context: Context): Boolean =
    context.applicationContext.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
      Configuration.UI_MODE_NIGHT_YES
}
