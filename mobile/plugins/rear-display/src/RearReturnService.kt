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
        runCatching { IRearMove.Stub.asInterface(service).restoreFromClock() }
        main.post { close() }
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
    if (closed) return
    closed = true
    Shizuku.removeBinderReceivedListener(ready)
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
