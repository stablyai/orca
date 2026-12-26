package dev.orca.app.rear

import android.content.ComponentName
import android.content.Intent
import android.content.ServiceConnection
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.view.Display
import android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
import androidx.core.view.WindowInsetsControllerCompat

internal fun isRearDisplay(display: Display): Boolean {
  val mode = display.mode
  return display.displayId != Display.DEFAULT_DISPLAY &&
    ((mode.physicalWidth == 976 && mode.physicalHeight == 596) ||
      (mode.physicalWidth == 596 && mode.physicalHeight == 976))
}

class RearActivity : MainActivity() {
  override fun getMainComponentName() = "OrcaBoard"

  private val main = Handler(Looper.getMainLooper())
  private val displays by lazy { getSystemService(DisplayManager::class.java) }
  private var rearId: Int? = null
  private var stopped = false
  private var exiting = false
  private var bound = false
  private var lastPower = Display.STATE_UNKNOWN
  private val connection = object : ServiceConnection {
    override fun onServiceConnected(name: ComponentName, service: IBinder) = Unit
    override fun onServiceDisconnected(name: ComponentName) = cancelRestore()
  }
  private val release = Runnable { cancelRestore() }
  private val restore = Runnable {
    if (!canRestore() || bound) return@Runnable
    bound = runCatching {
      bindService(Intent(this, RearReturnService::class.java), connection, BIND_AUTO_CREATE)
    }.getOrDefault(false)
    if (bound) main.postDelayed(release, 8000L)
  }

  private fun canRestore(): Boolean {
    val current = window.decorView.display ?: return false
    return stopped && !exiting && !isFinishing && !isDestroyed && !isChangingConfigurations &&
      current.displayId == rearId && isRearDisplay(current) && Build.MANUFACTURER.equals("Xiaomi", true)
  }

  private fun scheduleRestore() {
    if (!canRestore() || bound) return
    main.removeCallbacks(restore)
    // Let the rear home animation settle before checking which task took over.
    main.postDelayed(restore, 950L)
  }

  private fun cancelRestore() {
    main.removeCallbacks(restore)
    main.removeCallbacks(release)
    if (bound) {
      bound = false
      unbindService(connection)
    }
  }

  private val displayListener = object : DisplayManager.DisplayListener {
    override fun onDisplayAdded(id: Int) = Unit
    override fun onDisplayRemoved(id: Int) {
      if (id == rearId) cancelRestore()
    }
    override fun onDisplayChanged(id: Int) {
      if (id != rearId) return
      val power = displays.getDisplay(id)?.state ?: return
      if (power == Display.STATE_ON && lastPower != Display.STATE_ON) scheduleRestore()
      lastPower = power
    }
  }

  private fun syncDisplay() {
    val current = window.decorView.display?.takeIf(::isRearDisplay)
    if (current?.displayId == rearId) return
    rearId = current?.displayId
    lastPower = current?.state ?: Display.STATE_UNKNOWN
    if (Build.VERSION.SDK_INT >= 27) setShowWhenLocked(current != null)
    if (current != null) {
      window.addFlags(FLAG_KEEP_SCREEN_ON)
    } else {
      window.clearFlags(FLAG_KEEP_SCREEN_ON)
      cancelRestore()
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.decorView.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> syncDisplay() }
    displays.registerDisplayListener(displayListener, main)
  }

  override fun onResume() {
    stopped = false
    // Focusing the board resumes us before SurfaceFlinger has confirmed its output.
    main.removeCallbacks(restore)
    super.onResume()
    syncDisplay()
  }

  override fun onStop() {
    super.onStop()
    cancelRestore()
    stopped = true
    scheduleRestore()
  }

  override fun invokeDefaultOnBackPressed() {
    // The board confirms an intentional close before calling BackHandler.exitApp().
    exiting = true
    cancelRestore()
    window.clearFlags(FLAG_KEEP_SCREEN_ON)
    finishAndRemoveTask()
  }

  override fun onDestroy() {
    exiting = true
    displays.unregisterDisplayListener(displayListener)
    cancelRestore()
    super.onDestroy()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (!hasFocus) return
    syncDisplay()
    val bars = WindowInsetsControllerCompat(window, window.decorView)
    bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    bars.hide(androidx.core.view.WindowInsetsCompat.Type.systemBars())
  }
}
