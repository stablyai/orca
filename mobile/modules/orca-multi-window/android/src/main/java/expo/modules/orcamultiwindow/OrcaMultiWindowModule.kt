package expo.modules.orcamultiwindow

import android.app.Activity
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

private const val MAX_ROUTE_LENGTH = 4096

data class OrcaWindowBinding(
  val windowId: String,
  val route: String?,
  val secondary: Boolean
)

// The Activity that owns each window's ReactContext is bound from the app side as soon as the instance starts.
object OrcaWindowRegistry {
  private val byContext = WeakHashMap<Context, OrcaWindowBinding>()
  private var pending: OrcaWindowBinding? = null

  fun prepare(binding: OrcaWindowBinding) {
    pending = binding
  }

  fun bind(context: Context?, binding: OrcaWindowBinding) {
    if (context != null) {
      byContext[context] = binding
    }
    if (pending === binding) {
      pending = null
    }
  }

  fun forContext(context: Context?): OrcaWindowBinding? =
    context?.let { byContext[it] } ?: pending

  fun forActivity(activity: Activity?): OrcaWindowBinding? {
    val intent = activity?.intent ?: return null
    val secondary = intent.getBooleanExtra(EXTRA_WINDOW_SECONDARY, false)
    return OrcaWindowBinding(
      windowId = if (secondary) (intent.getStringExtra(EXTRA_WINDOW_ID) ?: "") else "",
      route = if (secondary) intent.getStringExtra(EXTRA_WINDOW_ROUTE) else null,
      secondary = secondary
    )
  }
}

class OrcaMultiWindowModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OrcaMultiWindow")

    // Read once per JS runtime: a secondary window's runtime stays bound to its own Activity.
    Function("getWindowInfo") {
      val binding =
        OrcaWindowRegistry.forContext(appContext.reactContext) ?:
          OrcaWindowRegistry.forActivity(appContext.currentActivity)
      mapOf(
        "windowId" to (binding?.windowId ?: ""),
        "route" to (binding?.route ?: ""),
        "secondary" to (binding?.secondary == true)
      )
    }

    Function("openInNewWindow") { route: String, sideBySide: Boolean ->
      if (!isValidRoute(route)) {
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

  // Routes travel from the phone's own router; accept only a relative ASCII path with query.
  private fun isValidRoute(route: String): Boolean =
    route.length in 1..MAX_ROUTE_LENGTH &&
      route.startsWith("/") &&
      route.all { it.code in 0x21..0x7e }
}
