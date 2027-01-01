package expo.modules.orcamobilewebshell

import android.animation.ValueAnimator
import android.content.ContentResolver
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.view.Window
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.interfaces.ExtraWindowEventListener

/**
 * When the keyboard began its move and how long all of it takes. React Native reports the new height
 * as the move starts, in the layout between onPrepare and onStart, but gives no duration.
 */
internal object MobileWebShellKeyboardMotion {
  private const val HEARD_LATE_MS = 500L

  private data class Move(val startedAt: Long, val durationMs: Long)

  @Volatile private var move: Move? = null

  /** A sheet the app draws is a window of its own, and the keyboard types into that one. */
  val sheets = object : ExtraWindowEventListener {
    override fun onExtraWindowCreate(window: Window) = observe(window)

    override fun onExtraWindowDestroy(window: Window) = Unit
  }

  fun observe(window: Window) {
    // Before Android 11 the system does not say how its keyboard moves.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
    val resolver = window.context.applicationContext.contentResolver
    ViewCompat.setWindowInsetsAnimationCallback(
      window.decorView,
      object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
        override fun onPrepare(animation: WindowInsetsAnimationCompat) {
          // A keyboard a finger moves has a duration of -1, so it counts as arrived.
          if (movesKeyboard(animation)) {
            val duration = (animation.durationMillis * animatorScale(resolver)).toLong()
            move = if (duration > 0) Move(SystemClock.uptimeMillis(), duration) else null
          }
        }

        override fun onProgress(
          insets: WindowInsetsCompat,
          runningAnimations: List<WindowInsetsAnimationCompat>
        ): WindowInsetsCompat = insets
      }
    )
  }

  /**
   * How long the whole move takes and how much of it has passed; null when the keyboard has not moved
   * lately. One that just stopped still counts, for JavaScript that hears of it late.
   */
  fun current(): Map<String, Int>? {
    val last = move ?: return null
    val passed = SystemClock.uptimeMillis() - last.startedAt
    if (passed > last.durationMs + HEARD_LATE_MS) return null
    return mapOf("ms" to last.durationMs.toInt(), "passedMs" to passed.toInt())
  }

  private fun movesKeyboard(animation: WindowInsetsAnimationCompat): Boolean =
    (animation.typeMask and WindowInsetsCompat.Type.ime()) != 0

  /** The phone's animation speed; 0 with animations removed. The reported duration leaves it out. */
  private fun animatorScale(resolver: ContentResolver): Float =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      ValueAnimator.getDurationScale()
    } else {
      Settings.Global.getFloat(resolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    }
}
