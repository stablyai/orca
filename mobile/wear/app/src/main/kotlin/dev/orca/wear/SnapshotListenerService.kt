package dev.orca.wear

import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.WearableListenerService
import dev.orca.watchwire.WatchWire

/** Caches the phone's snapshot, whether it arrives as a Data Item or as the answer to a refresh. */
class SnapshotListenerService : WearableListenerService() {
    override fun onDataChanged(events: DataEventBuffer) {
        events
            .filter { it.type == DataEvent.TYPE_CHANGED && it.dataItem.uri.path == WatchWire.SNAPSHOT_PATH }
            .mapNotNull { SnapshotCodec.decode(DataMapItem.fromDataItem(it.dataItem).dataMap.getString(WatchWire.SNAPSHOT_KEY)) }
            .forEach { SnapshotStore.save(applicationContext, it) }
    }

    override fun onMessageReceived(event: MessageEvent) {
        if (event.path != WatchWire.REPLY_PATH) return
        SnapshotCodec.decodeReply(String(event.data, Charsets.UTF_8))
            ?.let { SnapshotStore.save(applicationContext, it, fromRefreshReply = true) }
    }
}
