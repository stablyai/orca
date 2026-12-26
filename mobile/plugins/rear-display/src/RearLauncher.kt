package dev.orca.app.rear

import android.app.Activity
import android.app.ActivityManager
import android.app.ActivityOptions
import android.app.AlertDialog
import android.app.KeyguardManager
import android.content.ComponentName
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.widget.Toast
import kotlin.concurrent.thread
import rikka.shizuku.Shizuku

/** Only this separate launcher opts in to Shizuku. The paired client and board never request it. */
class RearLauncher : Activity() {
  private val main = Handler(Looper.getMainLooper())
  private val board by lazy { Intent(this, RearActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
  private val args by lazy {
    Shizuku.UserServiceArgs(ComponentName(this, RearMoveService::class.java))
      .processNameSuffix("boardMover").daemon(false).version(BuildConfig.VERSION_CODE)
  }
  private var bound = false
  private var started = false
  private var confirmation: AlertDialog? = null
  private val unavailable = Runnable { preview("请先启动 Shizuku，当前为主屏预览", "Start Shizuku to use the rear screen") }
  private val failure = Runnable { preview("背屏启动失败，可使用 Mac 脚本重试", "Could not move the board. Try the Mac script.") }

  private fun preview(zh: String, en: String) {
    if (isFinishing || isDestroyed) return
    val text = if (resources.configuration.locales[0].language == "zh") zh else en
    Toast.makeText(this, text, Toast.LENGTH_LONG).show()
    if (!started) startActivity(board)
    finish()
  }

  private val connection = object : ServiceConnection {
    override fun onServiceConnected(name: ComponentName, service: IBinder) {
      if (isFinishing || isDestroyed || started) return
      started = true
      startActivity(board)
      thread(name = "OrcaRearMove") {
        val ok = runCatching { IRearMove.Stub.asInterface(service).showBoard() }.getOrDefault(false)
        main.post { if (ok) finish() else failure.run() }
      }
    }

    override fun onServiceDisconnected(name: ComponentName) {
      if (bound) failure.run()
    }
  }

  private fun bindMover() {
    if (isFinishing || isDestroyed || bound) return
    main.postDelayed(failure, 10000)
    bound = true
    runCatching { Shizuku.bindUserService(args, connection) }.onFailure { failure.run() }
  }

  private val permission = Shizuku.OnRequestPermissionResultListener { code, result ->
    if (code == 51) {
      if (result == PERMISSION_GRANTED) bindMover()
      else preview("未授权 Shizuku，当前为主屏预览", "Shizuku permission denied. Showing preview.")
    }
  }

  private val ready = Shizuku.OnBinderReceivedListener {
    main.removeCallbacks(unavailable)
    if (!isFinishing && !isDestroyed) {
      runCatching {
        if (Shizuku.checkSelfPermission() == PERMISSION_GRANTED) bindMover()
        else if (!Shizuku.shouldShowRequestPermissionRationale()) Shizuku.requestPermission(51)
        else preview("请在 Shizuku 中授权 Orca Rear", "Allow Orca Rear in Shizuku")
      }.onFailure { unavailable.run() }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Any app may invoke a launcher intent. A past Shizuku grant is not consent to a new session.
    val zh = resources.configuration.locales[0].language == "zh"
    confirmation = AlertDialog.Builder(this)
      .setTitle(if (zh) "打开 Orca 看板？" else "Open Orca Board?")
      .setMessage(if (zh) "锁屏后，背屏仍可能显示额度和任务状态。" else
        "Quota and task status may remain visible on the rear display while the phone is locked.")
      .setNegativeButton(android.R.string.cancel) { _, _ -> finish() }
      .setOnCancelListener { finish() }
      .setPositiveButton(if (zh) "打开" else "Open") { _, _ ->
        if (getSystemService(KeyguardManager::class.java)?.isDeviceLocked == false) {
          startConfirmedBoard()
        } else finish()
      }
      .show().also {
        it.getButton(AlertDialog.BUTTON_POSITIVE).filterTouchesWhenObscured = true
      }
  }

  private fun startConfirmedBoard() {
    val display = getSystemService(DisplayManager::class.java)?.displays?.singleOrNull(::isRearDisplay)
    if (display == null) {
      startActivity(board)
      finish()
      return
    }
    if (!Build.MANUFACTURER.equals("Xiaomi", true)) {
      val launched = runCatching {
        if (Build.VERSION.SDK_INT >= 29 && getSystemService(ActivityManager::class.java)
            ?.isActivityStartAllowedOnDisplay(this, display.displayId, board) == true) {
          startActivity(board, ActivityOptions.makeBasic().setLaunchDisplayId(display.displayId).toBundle())
          true
        } else false
      }.getOrDefault(false)
      if (!launched) startActivity(board)
      finish()
      return
    }
    main.postDelayed(unavailable, 1800)
    Shizuku.addRequestPermissionResultListener(permission)
    Shizuku.addBinderReceivedListenerSticky(ready)
  }

  override fun onDestroy() {
    confirmation?.dismiss()
    main.removeCallbacksAndMessages(null)
    Shizuku.removeBinderReceivedListener(ready)
    Shizuku.removeRequestPermissionResultListener(permission)
    if (bound) {
      bound = false
      runCatching { Shizuku.unbindUserService(args, connection, true) }
    }
    super.onDestroy()
  }
}
