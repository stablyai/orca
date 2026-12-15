package dev.orca.wear

import android.app.PendingIntent
import android.content.Intent
import androidx.wear.watchface.complications.data.ComplicationData
import androidx.wear.watchface.complications.data.ComplicationType
import androidx.wear.watchface.complications.data.NoDataComplicationData
import androidx.wear.watchface.complications.data.PlainComplicationText
import androidx.wear.watchface.complications.data.ShortTextComplicationData
import androidx.wear.watchface.complications.datasource.ComplicationRequest
import androidx.wear.watchface.complications.datasource.SuspendingComplicationDataSourceService

/** SHORT_TEXT complication: how many sessions wait on the user. */
class NeedsYouComplicationService : SuspendingComplicationDataSourceService() {
    override fun getPreviewData(type: ComplicationType): ComplicationData? = render(type, 2)

    override suspend fun onComplicationRequest(request: ComplicationRequest): ComplicationData? =
        render(
            request.complicationType,
            FleetPresentation.needsInputCount(SnapshotStore.current(this), System.currentTimeMillis()),
        )

    /** A null count is no data or stale data: show that, never a 0 that reads as all clear. */
    private fun render(type: ComplicationType, count: Int?): ComplicationData? {
        if (type != ComplicationType.SHORT_TEXT) return null
        if (count == null) return NoDataComplicationData()
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, WearActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return ShortTextComplicationData.Builder(
            text = PlainComplicationText.Builder(count.toString()).build(),
            contentDescription = PlainComplicationText.Builder(
                resources.getQuantityString(R.plurals.needs_you_description, count, count),
            ).build(),
        )
            .setTitle(PlainComplicationText.Builder(getString(R.string.complication_title)).build())
            .setTapAction(open)
            .build()
    }
}
