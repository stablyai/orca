package dev.orca.wear

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

class WatchCommandsTest {
    // watchCommandSchema is strict: any extra or missing key makes the phone answer `invalid`.
    @Test
    fun commandsCarryExactlyTheKeysTheStrictContractAccepts() {
        val refresh = Json.parseToJsonElement(WatchCommands.refresh("c1")).jsonObject
        assertEquals(setOf("v", "id", "type"), refresh.keys)
        assertEquals("refresh", refresh.getValue("type").jsonPrimitive.content)

        val open = Json.parseToJsonElement(WatchCommands.openOnPhone("c2", "h1|chat|s1")).jsonObject
        assertEquals(setOf("v", "id", "type", "sessionKey"), open.keys)
        assertEquals("h1|chat|s1", open.getValue("sessionKey").jsonPrimitive.content)
        assertEquals("1", open.getValue("v").jsonPrimitive.content)
    }
}
