package expo.modules.orcahomeshortcuts

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.PersistableBundle
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val EXTRA_PAIRED_HOST = "pairedHostId"
private const val EXTRA_EXECUTION_HOST = "executionHost"
private const val EXTRA_LOOK = "look"

class OrcaHomeShortcutsModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("OrcaHomeShortcuts")

    Function("isPinSupported") {
      ShortcutManagerCompat.isRequestPinShortcutSupported(context)
    }

    AsyncFunction("pinned") {
      pinnedShortcuts().map {
        mapOf(
          "id" to it.id,
          EXTRA_PAIRED_HOST to it.extras?.getString(EXTRA_PAIRED_HOST).orEmpty(),
          EXTRA_EXECUTION_HOST to it.extras?.getString(EXTRA_EXECUTION_HOST).orEmpty(),
          EXTRA_LOOK to it.extras?.getString(EXTRA_LOOK).orEmpty()
        )
      }
    }

    AsyncFunction("requestPin") { shortcut: HomeShortcutRecord ->
      val info = shortcutInfo(shortcut)
      // Android keeps an already pinned shortcut's old name and icon through a new pin request.
      if (pinnedShortcuts().any { it.id == shortcut.id }) {
        ShortcutManagerCompat.updateShortcuts(context, listOf(info))
      }
      ShortcutManagerCompat.requestPinShortcut(context, info, null)
    }

    AsyncFunction("update") { shortcut: HomeShortcutRecord ->
      ShortcutManagerCompat.updateShortcuts(context, listOf(shortcutInfo(shortcut)))
    }
  }

  private fun pinnedShortcuts(): List<ShortcutInfoCompat> =
    ShortcutManagerCompat.getShortcuts(context, ShortcutManagerCompat.FLAG_MATCH_PINNED)

  private fun shortcutInfo(shortcut: HomeShortcutRecord): ShortcutInfoCompat {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)?.component
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(shortcut.url)).setComponent(launch)
    val icon = HomeShortcutIconPainter(context).paint(shortcut.icon)
    return ShortcutInfoCompat.Builder(context, shortcut.id)
      .setShortLabel(shortcut.label)
      .setLongLabel(shortcut.label)
      .setIcon(IconCompat.createWithAdaptiveBitmap(icon))
      .setIntent(intent)
      .setExtras(
        PersistableBundle().apply {
          putString(EXTRA_PAIRED_HOST, shortcut.pairedHostId)
          putString(EXTRA_EXECUTION_HOST, shortcut.executionHost)
          putString(EXTRA_LOOK, shortcut.look)
        }
      )
      .build()
  }
}
