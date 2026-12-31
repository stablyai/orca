import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { ProgramStatusFacetStore } from '../program-status/facet-store'
import type { PaneWaitReasons } from '../wait-reason/pane-wait-reasons'
import type { HookStatusRows } from './hook-status-rows'
import { toMutationIdentity } from './status-row-comparison'
import type { EnrichedAgentHookEventPayload } from './status-row-types'
import type { StatusSubscribers } from './status-subscribers'

/** Tells windows and subscribers about a row, with the pane's OSC 7501 facet and wait reason stitched on. */
export class StatusPublisher {
  constructor(
    private readonly rows: Pick<HookStatusRows, 'get'>,
    private readonly facets: Pick<ProgramStatusFacetStore, 'stitch'>,
    private readonly waitReasons: Pick<PaneWaitReasons, 'stitch'>,
    private readonly subscribers: Pick<
      StatusSubscribers,
      'emitStatus' | 'emitStatusToWindow' | 'rowMutations'
    >
  ) {}

  private stitchRow<
    T extends Pick<
      EnrichedAgentHookEventPayload,
      'paneKey' | 'programStatus' | 'waitReason' | 'observation' | 'payload'
    >
  >(row: T): T {
    return this.waitReasons.stitch(this.facets.stitch(row))
  }

  publish(row: EnrichedAgentHookEventPayload): void {
    this.subscribers.emitStatus(this.stitchRow(row))
  }

  /** A restated row for window readers only: no transition, so no enriched subscriber runs. */
  republishAsReplay(row: EnrichedAgentHookEventPayload): void {
    this.subscribers.emitStatusToWindow({ ...this.stitchRow(row), isReplay: true })
  }

  /** Facet-only ticks reach row/window readers, without triggering enriched transition subscribers. */
  republishFacet(paneKey: string): void {
    const row = this.rows.get(paneKey)
    if (!row || row.providerSessionOnly === true) {
      return
    }
    this.subscribers.emitStatusToWindow({ ...this.stitchRow(row), programStatusOnly: true })
    this.emitUnchangedRow(row)
  }

  /** Wait-reason-only updates reach window and paired readers without firing transition subscribers. */
  republishWaitReason(paneKey: string): void {
    const row = this.rows.get(paneKey)
    if (row) {
      if (row.providerSessionOnly === true) {
        return
      }
      this.subscribers.emitStatusToWindow({ ...this.stitchRow(row), waitReasonOnly: true })
      this.emitUnchangedRow(row)
      return
    }
    const now = Date.now()
    const tabId = parsePaneKey(paneKey)?.tabId
    this.subscribers.emitStatusToWindow(
      this.stitchRow({
        paneKey,
        connectionId: null,
        ...(tabId ? { tabId } : {}),
        payload: { state: 'working', prompt: '' },
        receivedAt: now,
        stateStartedAt: now,
        waitReasonOnly: true
      })
    )
  }

  /** Window readers and session.tabs see a row's new id with no hook event attached, so no
   *  transition effect or enriched subscriber runs again. */
  publishIdentity(row: EnrichedAgentHookEventPayload): void {
    // An id is no provider event: drop the row's last hook signals so no reader re-acts on them.
    const {
      hookEventName: _hookEventName,
      hasExplicitPrompt: _hasExplicitPrompt,
      promptInteractionKey: _promptInteractionKey,
      authorityRestartId: _authorityRestartId,
      ...projection
    } = row
    this.subscribers.emitStatusToWindow({
      ...this.stitchRow(projection),
      isReplay: true,
      identityOnly: true
    })
    this.emitUnchangedRow(row)
  }

  private emitUnchangedRow(row: EnrichedAgentHookEventPayload): void {
    const identity = toMutationIdentity(row)
    this.subscribers.rowMutations.emit({ before: identity, after: identity })
  }
}
