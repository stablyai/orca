package expo.modules.orcamultiwindow

import android.content.Context
import android.content.Intent
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID
import java.util.WeakHashMap

// Shared with OrcaWindowActivity and OrcaMobileWebShellPackage (which checks the secondary marker).
const val EXTRA_WINDOW_ROUTE = "orca.multiWindow.route"
const val EXTRA_WINDOW_ID = "orca.multiWindow.id"
const val EXTRA_WINDOW_SECONDARY = "orca.multiWindow.secondary"
const val WINDOW_ACTIVITY_CLASS = "OrcaWindowActivity"

// Mirrors BRIDGE_MAX_ROUTE_HREF_CHARS in mobile/src/mobile-web-shell/bridge/protocol/bridge-caps.ts.
const val MAX_WINDOW_ROUTE_CHARS = 2048

data class OrcaWindowBinding(
  val windowId: String,
  val route: String?,
  val secondary: Boolean
)

// The Activity that owns each window's ReactContext is bound from the app side as soon as the instance starts.
object OrcaWindowRegistry {
  private val byContext = WeakHashMap<Context, OrcaWindowBinding>()

  @Synchronized
  fun bind(context: Context?, binding: OrcaWindowBinding) {
    if (context != null) {
      byContext[context] = binding
    }
  }

  @Synchronized
  fun forContext(context: Context?): OrcaWindowBinding? = context?.let { byContext[it] }
}

// Shared by openInNewWindow and OrcaWindowActivity when it reads a launch intent.
// Mirrors BRIDGE_ROUTE_HREF_PATTERN: relative path segments (no empty, dot or backslash
// segments) with an optional query, no fragment or whitespace, bounded length.
fun isValidWindowRoute(route: String): Boolean {
  if (route.length !in 1..MAX_WINDOW_ROUTE_CHARS) {
    return false
  }
  if (!route.startsWith("/") || route.startsWith("//")) {
    return false
  }
  if (route.any { it.code < 0x21 || it.code > 0x7e }) {
    return false
  }
  if (route.contains('\\') || route.contains('#')) {
    return false
  }
  val queryIndex = route.indexOf('?')
  val path = if (queryIndex >= 0) route.substring(0, queryIndex) else route
  if (queryIndex >= 0 && route.substring(queryIndex + 1).any { it.isWhitespace() || it == '#' }) {
    return false
  }
  if (path == "/") {
    return true
  }
  val withoutTrailingSlash = if (path.endsWith("/")) path.dropLast(1) else path
  val segments = withoutTrailingSlash.substring(1).split('/')
  if (segments.any { it.isEmpty() }) {
    return false
  }
  return segments.none { segment ->
    val lower = segment.lowercase()
    lower == "." || lower == ".." || lower == "%2e" || lower == "%2e%2e"
  }
}

class OrcaMultiWindowModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OrcaMultiWindow")

    // Read once per JS runtime: a secondary window's runtime stays bound to its own Activity.
    Function("getWindowInfo") {
      val binding = OrcaWindowRegistry.forContext(appContext.reactContext)
      mapOf(
        "windowId" to (binding?.windowId ?: ""),
        "route" to (binding?.route ?: ""),
        "secondary" to (binding?.secondary == true)
      )
    }

    Function("openInNewWindow") { route: String, sideBySide: Boolean ->
      if (!isValidWindowRoute(route)) {
        return@Function false
      }
      val activity = appContext.currentActivity ?: return@Function false
      try {
        val intent = Intent().apply {
          setClassName(activity.packageName, activity.packageName + "." + WINDOW_ACTIVITY_CLASS)
          putExtra(EXTRA_WINDOW_ROUTE, route)
          putExtra(EXTRA_WINDOW_ID, UUID.randomUUID().toString())
          putExtra(EXTRA_WINDOW_SECONDARY, true)
          addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK or
              Intent.FLAG_ACTIVITY_NEW_DOCUMENT or
              Intent.FLAG_ACTIVITY_MULTIPLE_TASK or
              Intent.FLAG_ACTIVITY_RETAIN_IN_RECENTS
          )
          if (sideBySide && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            addFlags(Intent.FLAG_ACTIVITY_LAUNCH_ADJACENT)
          }
        }
        activity.startActivity(intent)
        true
      } catch (_: Exception) {
        false
      }
    }
  }
}
