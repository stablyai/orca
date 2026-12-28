package dev.orca.app.rear

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RearStackTest {
  private val pkg = "dev.orca.app.rear"
  private val board = "$pkg/$pkg.RearActivity"
  private val clock = "com.xiaomi.subscreencenter/.SubScreenLauncher"

  private fun task(
    root: Int,
    component: String,
    visible: Boolean,
    display: Int = 1,
    id: Int = root,
    user: Int = 0,
    top: String = component
  ) = """
    RootTask id=$root bounds=[0,0][976,596] displayId=$display userId=$user
      taskId=$id: $component bounds=[0,0][976,596] userId=$user visible=$visible topActivity=ComponentInfo{$top}
  """.trimIndent()

  private fun find(vararg entries: String, behindClock: String? = "1"): BoardTask? {
    val stack = RearStack(pkg, behindClock)
    entries.forEach { it.lineSequence().forEach(stack::read) }
    return stack.board()
  }

  private val home = task(3, clock, true, id = 4)
  private val hidden = task(42, board, false)

  @Test fun taskHistoryIsNotEvidenceOfOutput() {
    assertTrue(isBoardOutput("Output Layer 0x1234 ($board#123)", pkg))
    assertFalse(isBoardOutput("Layer history $board#123", pkg))
    assertFalse(isBoardOutput("Output Layer 0x1234 (${board}Other#123)", pkg))
    assertFalse(isBoardOutput("Output Layer 0x1234 ($pkg/$pkg.MainActivity#123)", pkg))
  }

  @Test fun restoresOnlyBehindTheRearClock() {
    val camera = "camera/.Preview"
    assertEquals(BoardTask("42", "1"), find(home, hidden, task(7, camera, true, display = 0)))
    assertNull(find(home, hidden, task(7, camera, true)))
    assertNull(find(task(3, clock, true, top = camera), hidden))
    assertNull(find(home, hidden, task(7, camera, true).replace("visible=true", "unknown")))
    assertNull(find(hidden))
    assertNull(find(home, task(42, board, true)))
  }

  @Test fun rejectsAmbiguousOrForeignTasks() {
    assertNull(find(home, hidden, hidden))
    assertNull(find(home, task(42, board, false, user = 10)))
    assertNull(find(home, task(42, board, false, display = 0)))
    assertNull(find(home, task(41, board, false, id = 42)))
    assertNull(find(home, task(42, board, false, top = "other/.Screen")))
    assertNull(find(home, task(42, board + "Other", false)))
  }

  @Test fun initialMoveRequiresAVisibleBoard() {
    assertEquals(BoardTask("42", "0"), find(task(42, board, true, display = 0), behindClock = null))
    assertNull(find(hidden, behindClock = null))
    assertNull(find(home, behindClock = null))
  }
}
