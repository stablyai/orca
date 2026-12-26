package dev.orca.app.rear

import android.app.Service
import android.content.ComponentName
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.os.Binder
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.widget.Toast
import kotlin.concurrent.thread
import rikka.shizuku.Shizuku

// The provider lives in the main process. A short, private bind keeps its API out of React.
class RearReturnService : Service() {
  private val main = Handler(Looper.getMainLooper())
  private val args by lazy {
    Shizuku.UserServiceArgs(ComponentName(this, RearMoveService::class.java))
      .tag("orcaBoardReturn").processNameSuffix("boardReturn").daemon(false)
      .version(BuildConfig.VERSION_CODE)
  }
  private var bound = false
  private var closed = false

  private val connection = object : ServiceConnection {
    override fun onServiceConnected(name: ComponentName, service: IBinder) {
      if (closed || !bound) return
      thread(name = "OrcaBoardReturn") {
        val result = runCatching { IRearMove.Stub.asInterface(service).restoreFromClock() }
          .getOrDefault(IRearMove.FAILED)
        main.post {
          if (!closed && result == IRearMove.FAILED) {
            val zh = resources.configuration.locales[0].language == "zh"
            Toast.makeText(this@RearReturnService, if (zh) "背屏恢复失败，请重新打开 Orca 看板" else
              "Could not restore the rear display. Reopen Orca Board.", Toast.LENGTH_LONG).show()
          }
          close()
        }
      }
    }
    override fun onServiceDisconnected(name: ComponentName) = close()
  }

  private val ready = Shizuku.OnBinderReceivedListener {
    if (!closed && !bound) {
      runCatching {
        if (Shizuku.checkSelfPermission() == PERMISSION_GRANTED) {
          bound = true
          Shizuku.bindUserService(args, connection)
        }
      }.onFailure { close() }
    }
  }

  override fun onBind(intent: Intent): IBinder {
    Shizuku.addBinderReceivedListenerSticky(ready)
    return Binder()
  }

  private fun close() {
    // A sticky callback can close synchronously before Shizuku registers this listener.
    Shizuku.removeBinderReceivedListener(ready)
    if (closed) return
    closed = true
    if (bound) {
      bound = false
      runCatching { Shizuku.unbindUserService(args, connection, true) }
    }
  }

  override fun onDestroy() {
    close()
    super.onDestroy()
  }
}
