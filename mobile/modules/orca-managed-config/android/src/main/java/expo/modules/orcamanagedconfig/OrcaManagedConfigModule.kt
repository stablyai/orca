package expo.modules.orcamanagedconfig

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.RestrictionsManager
import android.os.Build
import android.os.UserManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private val managedKeys = setOf("requiresignin", "allowedorgids", "ssodomainhint", "offlinegracehours")

class OrcaManagedConfigModule : Module() {
  private var observingContext: Context? = null
  private val receiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == Intent.ACTION_APPLICATION_RESTRICTIONS_CHANGED) {
        sendEvent("onChange")
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("OrcaManagedConfig")
    Events("onChange")

    AsyncFunction("getManagedConfig") {
      val context = checkNotNull(appContext.reactContext)
      val manager = checkNotNull(context.getSystemService(RestrictionsManager::class.java))
      val restrictions = manager.applicationRestrictions ?: return@AsyncFunction emptyMap<String, Any>()
      check(!restrictions.getBoolean(UserManager.KEY_RESTRICTIONS_PENDING)) {
        "Managed configuration is pending"
      }
      val config = mutableMapOf<String, Any>()
      for (key in restrictions.keySet()) {
        if (key.lowercase() !in managedKeys) continue
        @Suppress("DEPRECATION")
        val value = restrictions.get(key)
        check(value is String || value is Boolean || value is Int || value is Array<*> && value.all { it is String }) {
          "Unsupported managed configuration value"
        }
        config[key] = if (value is Array<*>) value.toList() else checkNotNull(value)
      }
      config
    }

    OnStartObserving {
      val context = checkNotNull(appContext.reactContext).applicationContext
      val filter = IntentFilter(Intent.ACTION_APPLICATION_RESTRICTIONS_CHANGED)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        @Suppress("DEPRECATION")
        context.registerReceiver(receiver, filter)
      }
      observingContext = context
    }
    OnStopObserving { stopObserving() }
    OnDestroy { stopObserving() }
  }

  private fun stopObserving() {
    observingContext?.unregisterReceiver(receiver)
    observingContext = null
  }
}
