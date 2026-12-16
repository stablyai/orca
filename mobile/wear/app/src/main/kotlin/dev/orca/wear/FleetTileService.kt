package dev.orca.wear

import android.content.ComponentName
import androidx.compose.ui.graphics.toArgb
import androidx.wear.protolayout.ActionBuilders
import androidx.wear.protolayout.ColorBuilders.argb
import androidx.wear.protolayout.DimensionBuilders.sp
import androidx.wear.protolayout.LayoutElementBuilders
import androidx.wear.protolayout.ModifiersBuilders
import androidx.wear.protolayout.ResourceBuilders
import androidx.wear.protolayout.TimelineBuilders
import androidx.wear.tiles.RequestBuilders
import androidx.wear.tiles.TileBuilders
import androidx.wear.tiles.TileService
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

/** Counts and the time of the last snapshot, read from the cache. A tap opens the app. */
class FleetTileService : TileService() {
    override fun onTileRequest(requestParams: RequestBuilders.TileRequest): ListenableFuture<TileBuilders.Tile> {
        val snapshot = SnapshotStore.current(this)
        val now = System.currentTimeMillis()
        val tile = TileBuilders.Tile.Builder()
            .setResourcesVersion(RESOURCES_VERSION)
            .setFreshnessIntervalMillis(FRESHNESS_MS)
            .setTileTimeline(TimelineBuilders.Timeline.fromLayoutElement(layout(snapshot, now)))
            .build()
        return Futures.immediateFuture(tile)
    }

    override fun onTileResourcesRequest(
        requestParams: RequestBuilders.ResourcesRequest,
    ): ListenableFuture<ResourceBuilders.Resources> =
        Futures.immediateFuture(ResourceBuilders.Resources.Builder().setVersion(RESOURCES_VERSION).build())

    private fun text(value: String, size: Float, color: Int) = LayoutElementBuilders.Text.Builder()
        .setText(value)
        .setFontStyle(
            LayoutElementBuilders.FontStyle.Builder().setSize(sp(size)).setColor(argb(color)).build(),
        )
        .build()

    private fun layout(snapshot: WatchSnapshot?, now: Long): LayoutElementBuilders.LayoutElement {
        val open = ModifiersBuilders.Clickable.Builder()
            .setId("open")
            .setOnClick(ActionBuilders.launchAction(ComponentName(this, WearActivity::class.java)))
            .build()
        val column = LayoutElementBuilders.Column.Builder()
            .setHorizontalAlignment(LayoutElementBuilders.HORIZONTAL_ALIGN_CENTER)
            .setModifiers(ModifiersBuilders.Modifiers.Builder().setClickable(open).build())
        if (snapshot == null) {
            return column
                .addContent(text(getString(R.string.tile_open), 16f, OrcaColors.textPrimary.toArgb()))
                .addContent(text(getString(R.string.tile_on_phone), 12f, OrcaColors.textSecondary.toArgb()))
                .build()
        }
        val counts = FleetPresentation.counts(snapshot)
        return column
            .addContent(
                text(
                    resources.getQuantityString(R.plurals.needs_you_count, counts.needsInput, counts.needsInput),
                    18f,
                    OrcaColors.needsInput.toArgb(),
                ),
            )
            .addContent(
                text(getString(R.string.tile_working, counts.working), 16f, OrcaColors.working.toArgb()),
            )
            .addContent(
                // Counts alone read as current, so an old snapshot says so instead.
                if (FleetPresentation.isStale(snapshot, now)) {
                    text(
                        getString(R.string.notice_stale, FleetPresentation.asOf(snapshot.generatedAt)),
                        12f,
                        OrcaColors.working.toArgb(),
                    )
                } else {
                    text(
                        getString(R.string.as_of, FleetPresentation.asOf(snapshot.generatedAt)),
                        12f,
                        OrcaColors.textSecondary.toArgb(),
                    )
                },
            )
            .build()
    }

    private companion object {
        const val RESOURCES_VERSION = "1"
        const val FRESHNESS_MS = 60_000L
    }
}
