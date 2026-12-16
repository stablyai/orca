package dev.orca.wear

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

class FleetViewModel(app: Application) : AndroidViewModel(app) {
    // Ticks so a snapshot that stops arriving turns stale without a new event.
    private val clock = flow {
        while (true) {
            emit(System.currentTimeMillis())
            delay(CLOCK_TICK_MS)
        }
    }

    val ui: StateFlow<FleetUi?> = combine(
        SnapshotStore.flow(app),
        PhoneLink.reachable(app),
        clock,
    ) { snapshot, reachable, now -> FleetPresentation.toUi(snapshot, reachable, now) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    fun refresh() {
        viewModelScope.launch { PhoneLink.refresh(getApplication()) }
    }

    fun openOnPhone(sessionKey: String) {
        viewModelScope.launch { PhoneLink.openOnPhone(getApplication(), sessionKey) }
    }

    private companion object {
        const val CLOCK_TICK_MS = 30_000L
    }
}
