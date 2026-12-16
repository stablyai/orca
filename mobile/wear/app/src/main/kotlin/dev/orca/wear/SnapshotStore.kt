package dev.orca.wear

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** Last snapshot received, kept in SharedPreferences so the tile and complication can read it cold. */
object SnapshotStore {
    private const val PREFS = "orca_snapshot"
    private const val KEY = "json"

    private val state = MutableStateFlow<WatchSnapshot?>(null)
    private var loaded = false

    @Synchronized
    fun flow(context: Context): StateFlow<WatchSnapshot?> {
        load(context)
        return state
    }

    fun current(context: Context): WatchSnapshot? = flow(context).value

    @Synchronized
    fun save(context: Context, incoming: WatchSnapshot, fromRefreshReply: Boolean = false) {
        load(context)
        if (!incoming.replaces(state.value, fromRefreshReply)) return
        val surfacesChanged = FleetPresentation.surfacesChanged(state.value, incoming, System.currentTimeMillis())
        prefs(context).edit().putString(KEY, SnapshotCodec.encode(incoming)).apply()
        state.value = incoming
        if (surfacesChanged) SurfaceRefresh.requestAll(context)
    }

    private fun load(context: Context) {
        if (loaded) return
        loaded = true
        state.value = SnapshotCodec.decode(prefs(context).getString(KEY, null))
    }

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
