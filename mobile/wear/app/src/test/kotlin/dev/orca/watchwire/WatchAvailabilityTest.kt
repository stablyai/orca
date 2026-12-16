package dev.orca.watchwire

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchAvailabilityTest {
    @Test
    fun aWatchIsPresentOnlyWhenSomeNodeDeclaresTheWatchCapability() {
        assertFalse(WatchAvailability.present(emptyList()))
        assertTrue(WatchAvailability.present(listOf("node-1")))
        assertTrue(WatchAvailability.present(setOf("node-1", "node-2")))
    }

    @Test
    fun theCapabilityNamesMatchWhatEachAppDeclares() {
        assertEquals("orca_watch", WatchWire.WATCH_CAPABILITY)
        assertEquals("orca_phone", WatchWire.PHONE_CAPABILITY)
    }
}
