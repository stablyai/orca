package dev.orca.wear

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.ScalingLazyListState
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material3.AppScaffold
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.Card
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.Text
import androidx.wear.compose.material3.TimeText

@Composable
fun FleetRoot(viewModel: FleetViewModel = viewModel()) {
    val ui by viewModel.ui.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { viewModel.refresh() }
    OrcaWearTheme {
        FleetScreen(ui, onOpenOnPhone = viewModel::openOnPhone, onRefresh = viewModel::refresh)
    }
}

@Composable
fun FleetScreen(ui: FleetUi?, onOpenOnPhone: (String) -> Unit, onRefresh: () -> Unit) {
    AppScaffold {
        val listState = rememberScalingLazyListState()
        ScreenScaffold(scrollState = listState, timeText = { TimeText() }) {
            when (ui) {
                null -> Message(stringResource(R.string.app_name), stringResource(R.string.loading))
                is FleetUi.NoData ->
                    if (ui.phoneUnreachable) {
                        Message(stringResource(R.string.unreachable_title), stringResource(R.string.unreachable_body))
                    } else {
                        Message(stringResource(R.string.waiting_title), stringResource(R.string.waiting_body))
                    }
                is FleetUi.Empty -> Message(
                    stringResource(R.string.empty_title),
                    noticeText(ui.notice, ui.asOf),
                    noticeColor(ui.notice),
                )
                is FleetUi.Fleet -> FleetList(ui, listState, onOpenOnPhone, onRefresh)
            }
        }
    }
}

@Composable
private fun noticeText(notice: Notice?, asOf: String): String = when (notice) {
    null -> stringResource(R.string.as_of, asOf)
    Notice.PHONE_UNREACHABLE -> stringResource(R.string.notice_phone, asOf)
    Notice.STALE -> stringResource(R.string.notice_stale, asOf)
    Notice.HOSTS_OFFLINE -> stringResource(R.string.notice_hosts, asOf)
}

private fun noticeColor(notice: Notice?) = if (notice == null) OrcaColors.textMuted else OrcaColors.working

@Composable
private fun statusLabel(status: SessionStatus): String = when (status) {
    SessionStatus.NEEDS_INPUT -> stringResource(R.string.status_needs_input)
    SessionStatus.WORKING -> stringResource(R.string.status_working)
    SessionStatus.DONE -> stringResource(R.string.status_done)
    SessionStatus.IDLE -> stringResource(R.string.status_idle)
}

@Composable
private fun Message(title: String, body: String, bodyColor: Color = OrcaColors.textSecondary) {
    Column(
        Modifier.fillMaxSize().padding(horizontal = 28.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(title, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        Text(body, style = MaterialTheme.typography.bodySmall, color = bodyColor, textAlign = TextAlign.Center)
    }
}

@Composable
private fun FleetList(
    ui: FleetUi.Fleet,
    state: ScalingLazyListState,
    onOpenOnPhone: (String) -> Unit,
    onRefresh: () -> Unit,
) {
    ScalingLazyColumn(state = state, modifier = Modifier.fillMaxSize()) {
        item { CountsHeader(ui.counts) }
        item {
            Text(
                noticeText(ui.notice, ui.asOf),
                style = MaterialTheme.typography.labelSmall,
                color = noticeColor(ui.notice),
            )
        }
        items(ui.rows, key = { it.key }) { row -> AgentCard(row, onClick = { onOpenOnPhone(row.key) }) }
        item { Button(onClick = onRefresh, label = { Text(stringResource(R.string.refresh)) }) }
    }
}

@Composable
private fun CountsHeader(counts: Counts) {
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Count(counts.needsInput, stringResource(R.string.status_needs_input), OrcaColors.needsInput)
        Count(counts.working, stringResource(R.string.status_working), OrcaColors.working)
        Count(counts.idle, stringResource(R.string.status_idle), OrcaColors.idle)
    }
}

@Composable
private fun Count(count: Int, label: String, color: Color) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(count.toString(), style = MaterialTheme.typography.numeralSmall, color = color)
        Text(label, style = MaterialTheme.typography.labelSmall, color = OrcaColors.textSecondary)
    }
}

@Composable
private fun AgentCard(row: AgentRow, onClick: () -> Unit) {
    val color = OrcaColors.of(row.status)
    Card(onClick = onClick) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.padding(end = 8.dp).size(8.dp).clip(CircleShape).background(color))
            Text(
                row.title,
                style = MaterialTheme.typography.labelMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        // The word as well as the colour, so state is never colour-only.
        Text(
            "${statusLabel(row.status)} · ${row.subtitle}",
            style = MaterialTheme.typography.labelSmall,
            color = color,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        row.detail?.let {
            Text(
                it,
                style = MaterialTheme.typography.bodySmall,
                color = OrcaColors.textSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
