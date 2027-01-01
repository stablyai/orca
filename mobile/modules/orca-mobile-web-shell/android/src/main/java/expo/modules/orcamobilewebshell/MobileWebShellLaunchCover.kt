package expo.modules.orcamobilewebshell

import android.app.Activity
import android.graphics.PointF
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.DisplayMetrics
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.FrameLayout
import android.widget.ImageView
import expo.modules.splashscreen.SplashScreenManager
import java.lang.ref.WeakReference
import kotlin.math.hypot

/** Android's own splash icon size, so the change from one to the other cannot be seen. */
private const val LOGO_DP = 288
private const val FADE_MS = 200L

/** JavaScript lifts it sooner; this only bounds a launch whose JavaScript never got that far. */
private const val LONGEST_MS = 12_000L
private const val COLD_LAUNCH_LIMIT_MS = 30_000L

/**
 * Stands in for the system splash while a page draws Home. The system one stops the window drawing at all, so
 * the page's slow first frame would only start once it had gone, and it came back over Home meanwhile.
 */
internal object MobileWebShellLaunchCover {
  private val main = Handler(Looper.getMainLooper())
  private var cover: WeakReference<View>? = null
  private var tap: PointF? = null

  // Read from the JavaScript thread.
  @Volatile var isPicture = false
    private set

  /** False when the splash's own resources are missing; the system splash then stays in charge. */
  fun show(activity: Activity, withPicture: Boolean, coldStart: Boolean = false): Boolean {
    val decor = activity.window?.decorView as? ViewGroup ?: return false
    val resources = activity.resources
    val color = resources.getIdentifier("splashscreen_background", "color", activity.packageName)
    val logo = resources.getIdentifier("splashscreen_logo", "drawable", activity.packageName)
    if (color == 0 || logo == 0) return false
    val size = (LOGO_DP * resources.displayMetrics.density).toInt()
    val view = object : FrameLayout(activity) {
      private var down: PointF? = null

      // Nothing under it is ready to be touched; the last tap is kept for when it is.
      override fun onTouchEvent(event: MotionEvent): Boolean {
        val slop = ViewConfiguration.get(activity).scaledTouchSlop
        when (event.actionMasked) {
          MotionEvent.ACTION_DOWN -> down = PointF(event.x, event.y)
          MotionEvent.ACTION_UP -> down?.let {
            if (hypot(event.x - it.x, event.y - it.y) <= slop) tap = PointF(event.x, event.y)
          }
        }
        return true
      }
      override fun onApplyWindowInsets(insets: WindowInsets) = insets
    }
    view.isClickable = true
    view.setBackgroundColor(activity.getColor(color))
    view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    val picture = if (withPicture) MobileWebShellLaunchPicture.take(activity) else null
    if (picture == null) {
      view.addView(
        ImageView(activity).apply {
          if (coldStart && resources.displayMetrics.densityDpi > DisplayMetrics.DENSITY_XHIGH) {
            setImageDrawable(resources.getDrawableForDensity(logo, DisplayMetrics.DENSITY_XHIGH, activity.theme))
          } else {
            setImageResource(logo)
          }
        },
        FrameLayout.LayoutParams(size, size, Gravity.CENTER)
      )
    } else {
      view.addView(
        ImageView(activity).apply { setImageBitmap(picture) },
        FrameLayout.LayoutParams(picture.width, picture.height)
      )
    }
    isPicture = picture != null
    tap = null
    decor.addView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    val shown = WeakReference<View>(view)
    cover = shown
    if (coldStart && Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
      // The two logos match. Fading the system one over our cover costs a second full-screen layer.
      activity.splashScreen.setOnExitAnimationListener { it.remove() }
    }
    SplashScreenManager.hide()
    main.postDelayed({ if (cover === shown) lift() }, if (coldStart) COLD_LAUNCH_LIMIT_MS else LONGEST_MS)
    return true
  }

  /** Answers with where the user last tapped a picture of Home, in dp. */
  fun lift(): Map<String, Float>? {
    val shown = cover ?: return null
    cover = null
    val picture = isPicture
    isPicture = false
    val view = shown.get() ?: return null
    val density = view.resources.displayMetrics.density
    val tapped = tap?.takeIf { picture }?.let { mapOf("x" to it.x / density, "y" to it.y / density) }
    // A frame later, so what is under it has been drawn at least once where it now is.
    view.postOnAnimation {
      view.animate().alpha(0f).setDuration(FADE_MS).withEndAction {
        // Not inside the animation's own pass over the decor's children.
        main.post { (view.parent as? ViewGroup)?.removeView(view) }
      }.start()
    }
    return tapped
  }
}
