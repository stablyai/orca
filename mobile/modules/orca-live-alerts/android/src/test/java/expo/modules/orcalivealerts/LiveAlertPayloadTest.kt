package expo.modules.orcalivealerts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveAlertPayloadTest {
  @Test
  fun `parses every phase the renderer knows`() {
    for (phase in listOf("working", "waiting", "lingering", "final")) {
      val payload = LiveAlertPayload.parse("""{"phase":"$phase","title":"Agent working"}""")
      assertEquals(phase, payload?.phase)
      assertTrue(payload!!.title.isNotBlank())
    }
  }

  @Test
  fun `rejects anything that is not a payload`() {
    assertNull(LiveAlertPayload.parse(null))
    assertNull(LiveAlertPayload.parse(""))
    assertNull(LiveAlertPayload.parse("not json"))
    assertNull(LiveAlertPayload.parse("""{"phase":"exploded","title":"Agent working"}"""))
    assertNull(LiveAlertPayload.parse("""{"phase":"working"}"""))
    assertNull(LiveAlertPayload.parse("""{"phase":"working","title":"  "}"""))
  }

  @Test
  fun `reads a JSON null as an absent field, not the string null`() {
    val payload =
      LiveAlertPayload.parse(
        """{"phase":"working","title":"Agent working","text":"","subText":null,"chipText":null,
           "progressTotal":null,"targetJson":null,"indeterminate":false}"""
      )!!
    assertNull(payload.subText)
    assertNull(payload.chipText)
    assertNull(payload.progressTotal)
    assertNull(payload.targetJson)
    assertEquals("", payload.text)
  }

  @Test
  fun `only the final phase is dismissable`() {
    assertTrue(ongoing("working"))
    assertTrue(ongoing("waiting"))
    assertTrue(ongoing("lingering"))
    assertTrue(!ongoing("final"))
  }

  @Test
  fun `a payload without startedAt keeps the post time`() {
    val before = System.currentTimeMillis()
    val payload = LiveAlertPayload.parse("""{"phase":"working","title":"Agent working"}""")!!
    assertTrue(payload.startedAt >= before)
  }

  @Test
  fun `the placeholder is a valid ongoing working card`() {
    val placeholder = LiveAlertPayload.placeholder()
    assertTrue(placeholder.isOngoing)
    assertTrue(placeholder.title.isNotBlank())
  }

  private fun ongoing(phase: String): Boolean =
    LiveAlertPayload.parse("""{"phase":"$phase","title":"Agent working"}""")!!.isOngoing
}
