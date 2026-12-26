package dev.orca.app.rear

import androidx.annotation.Keep
import kotlin.system.exitProcess

/**
 * Non-daemon Shizuku service. It accepts no parameters and only moves this
 * installation's dedicated board. Never move the user's foreground task.
 */
@Keep
class RearMoveService : IRearMove.Stub() {
  private val pkg = BuildConfig.APPLICATION_ID
  private val screen = Regex("""^Display id ([1-9]\d*): .*FLAG_TRUSTED.*real (?:976 x 596|596 x 976),""")

  private fun execute(vararg args: String, consume: (String) -> Unit = {}): Boolean {
    val process = ProcessBuilder(*args).redirectErrorStream(true).start()
    return try {
      process.inputStream.bufferedReader().useLines { it.forEach(consume) }
      process.waitFor() == 0
    } finally {
      process.destroy()
    }
  }

  private fun target(): String? {
    val targets = mutableListOf<String>()
    if (!execute("/system/bin/cmd", "display", "get-displays") { line ->
        if ("FLAG_OWN_DISPLAY_GROUP" in line) {
          screen.find(line)?.let { targets.add(it.groupValues[1]) }
        }
      }) return null
    return targets.singleOrNull()
  }

  private fun board(behindClock: String? = null): BoardTask? {
    val state = RearStack(pkg, behindClock)
    if (!execute("/system/bin/am", "stack", "list", consume = state::read)) return null
    return state.board()
  }

  private fun presented(task: BoardTask): Boolean {
    // HyperOS can report a visible task with no output layer. Never capture screen content.
    repeat(4) {
      Thread.sleep(250)
      if (board() == task) {
        var found = false
        if (execute("/system/bin/dumpsys", "-t", "1", "SurfaceFlinger") {
            if (isBoardOutput(it, pkg)) found = true
          } && found && board() == task) return true
      }
    }
    return false
  }

  // A swipe can put the Xiaomi clock above the board. Never start a new task here.
  override fun restoreFromClock(): Int = runCatching { restore() }.getOrDefault(IRearMove.FAILED)

  private fun restore(): Int {
    val display = target() ?: return IRearMove.SKIPPED
    val task = board(behindClock = display) ?: return IRearMove.SKIPPED
    if (target() != display || board(behindClock = display) != task) return IRearMove.SKIPPED
    if (!execute("/system/bin/am", "task", "focus", task.id)) return IRearMove.FAILED
    if (board() != task) return IRearMove.FAILED
    if (!execute("/system/bin/input", "-d", display, "keyevent", "KEYCODE_WAKEUP")) return IRearMove.FAILED
    return if (presented(task)) IRearMove.SHOWN else IRearMove.FAILED
  }

  override fun showBoard(): Boolean = try {
    moveIfReady()
  } catch (_: Exception) {
    false
  }

  private fun moveIfReady(): Boolean {
    val display = target() ?: return false
    // The launcher starts the board as its own UID. Allow the launch transition
    // to finish before moving the surface, or HyperOS can leave a black frame.
    Thread.sleep(1250)
    val first = board() ?: return false
    if (first.display != "0" && first.display != display) return false
    execute("/system/bin/input", "-d", display, "keyevent", "KEYCODE_WAKEUP")
    if (first.display != display) {
      if (board() != first || target() != display) return false
      if (!execute("/system/bin/am", "display", "move-stack", first.id, display)) return false
    }
    return presented(BoardTask(first.id, display))
  }

  override fun destroy(): Unit = exitProcess(0)
}
