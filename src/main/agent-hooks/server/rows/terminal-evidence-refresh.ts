import type { StatusPersistence } from '../persistence/status-persistence'
import type { CliWriterExecutions } from './cli-writer-executions'
import type { ConnectionWatermarks } from './connection-watermarks'
import type { HookStatusRows } from './hook-status-rows'
import type { RuntimeObservedPanes } from './runtime-observed-panes'
import type { StatusPublisher } from './status-publisher'
import type { StatusRowCommits } from './status-row-commits'
import type { StatusRowTiming } from './status-row-timing'
import type { EnrichedAgentHookEventPayload } from './status-row-types'
import type { StatusSubscribers } from './status-subscribers'

/** Renews a row whose terminal repeated what it already says: its clocks move, its status does not. */
export class TerminalEvidenceRefresh {
  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'canWrite' | 'write'>
      watermarks: Pick<ConnectionWatermarks, 'nextReceipt' | 'advance'>
      cliWriters: Pick<CliWriterExecutions, 'derive'>
      rowTiming: Pick<StatusRowTiming, 'stamp'>
      observedPanes: Pick<RuntimeObservedPanes, 'observe'>
      commits: Pick<StatusRowCommits, 'commit'>
      persistence: Pick<StatusPersistence, 'schedule'>
      publisher: Pick<StatusPublisher, 'publish' | 'republishAsReplay'>
      subscribers: Pick<StatusSubscribers, 'freshness'>
    }
  ) {}

  refresh(
    previous: EnrichedAgentHookEventPayload,
    mutationBefore?: EnrichedAgentHookEventPayload,
    /** restatesHookRow: a program lease renews and republishes only a hook row's evidence clock; receivedAt stays the last hook's time for precedence. */
    options: { emitEnrichedStatus?: boolean; newRun?: boolean; restatesHookRow?: boolean } = {},
    via: 'publish' | 'republishAsReplay' = 'publish'
  ): void {
    const { emitEnrichedStatus = false, newRun = false, restatesHookRow = false } = options
    if (!this.parts.rows.canWrite(previous)) {
      return
    }
    const now = this.parts.watermarks.nextReceipt(previous.connectionId)
    this.parts.watermarks.advance(previous.connectionId, now)
    const {
      receivedAt: _receivedAt,
      evidenceObservedAt: _evidenceObservedAt,
      stateStartedAt,
      observation: _observation,
      restoredUnconfirmed: _restoredUnconfirmed,
      isReplay: _isReplay,
      ...payload
    } = previous
    const refreshed = this.parts.cliWriters.derive(
      {
        ...payload,
        receivedAt: restatesHookRow ? previous.receivedAt : now,
        evidenceObservedAt: now,
        stateStartedAt,
        observation: restatesHookRow
          ? this.parts.rowTiming.stamp({ ...payload, isReplay: true }, 'hook', now)
          : this.parts.rowTiming.stamp(
              payload,
              previous.observation?.origin === 'launch' && !newRun ? 'launch' : 'osc',
              now
            )
      },
      mutationBefore ?? previous,
      newRun
    )
    this.parts.observedPanes.observe(refreshed.paneKey)
    if (!this.parts.rows.write(refreshed)) {
      return
    }
    this.parts.commits.commit(mutationBefore ?? previous, refreshed)
    this.parts.persistence.schedule()
    // Hidden resume identity can still say working; it must not renew awake or mobile leases.
    if (refreshed.providerSessionOnly === true) {
      return
    }
    this.parts.subscribers.freshness.emit({
      paneKey: refreshed.paneKey,
      state: refreshed.payload.state,
      receivedAt: now,
      observedInCurrentRuntime: true,
      ...(refreshed.worktreeId ? { worktreeId: refreshed.worktreeId } : {}),
      ...(refreshed.terminalHandle ? { terminalHandle: refreshed.terminalHandle } : {})
    })
    if (emitEnrichedStatus || restatesHookRow) {
      if (via === 'republishAsReplay') {
        this.parts.publisher.republishAsReplay(refreshed)
      } else {
        this.parts.publisher.publish(refreshed)
      }
    }
  }
}
