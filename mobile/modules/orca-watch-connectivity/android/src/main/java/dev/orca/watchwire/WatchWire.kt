package dev.orca.watchwire

/** Wire names shared by the phone module and the Wear app, which both compile this directory. */
object WatchWire {
    const val SNAPSHOT_PATH = "/orca/snapshot"
    const val COMMAND_PATH = "/orca/command"
    const val REPLY_PATH = "/orca/reply"
    const val SNAPSHOT_KEY = "snapshot"

    // Mirrored in each app's android_wear_capabilities resource.
    const val PHONE_CAPABILITY = "orca_phone"
    const val WATCH_CAPABILITY = "orca_watch"

    const val REPLY_DEADLINE_MS = 8_000L
    const val HEARTBEAT_MS = 60_000L
}

object WatchAvailability {
    /**
     * A watch is present when any node declares the watch capability. The caller asks for all nodes,
     * not only reachable ones, so a Bluetooth drop does not tear the gateway down and back up.
     */
    fun present(capabilityNodeIds: Collection<String>): Boolean = capabilityNodeIds.isNotEmpty()
}
