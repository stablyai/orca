package expo.modules.orcamobilewebshell

import android.animation.ValueAnimator
import android.app.Activity
import android.content.ContentResolver
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat

/**
 * How long the keyboard's move still takes. React Native reports the new height as the move starts,
 * in the layout between onPrepare and onStart, but gives no duration.
 */
internal object MobileWebShellKeyboardMotion {
  @Volatile private var endsAt = 0L

  fun observe(activity: Activity) {
    // Before Android 11 the system does not say how its keyboard moves.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
    val decor = activity.window?.decorView ?: return
    val resolver = activity.applicationContext.contentResolver
    ViewCompat.setWindowInsetsAnimationCallback(
      decor,
      object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
        override fun onPrepare(animation: WindowInsetsAnimationCompat) {
          // A keyboard a finger moves has a duration of -1, so it counts as arrived.
          if (movesKeyboard(animation)) {
            endsAt = SystemClock.uptimeMillis() + (animation.durationMillis * animatorScale(resolver)).toLong()
          }
        }

        override fun onProgress(
          insets: WindowInsetsCompat,
          runningAnimations: List<WindowInsetsAnimationCompat>
        ): WindowInsetsCompat = insets

        override fun onEnd(animation: WindowInsetsAnimationCompat) {
          if (movesKeyboard(animation)) endsAt = 0
        }
      }
    )
  }

  fun remainingMs(): Int = (endsAt - SystemClock.uptimeMillis()).coerceAtLeast(0).toInt()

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
