import type { ProgramStatusFacetStore } from '../program-status/facet-store'
import type { HookStatusRows } from './hook-status-rows'
import { toMutationIdentity } from './status-row-comparison'
import type { EnrichedAgentHookEventPayload } from './status-row-types'
import type { StatusSubscribers } from './status-subscribers'

/** Tells windows and subscribers about a row, with the pane's OSC 7501 facet stitched on. */
export class StatusPublisher {
  constructor(
    private readonly rows: Pick<HookStatusRows, 'get'>,
    private readonly facets: Pick<ProgramStatusFacetStore, 'stitch'>,
    private readonly subscribers: Pick<
      StatusSubscribers,
      'emitStatus' | 'emitStatusToWindow' | 'rowMutations'
    >
  ) {}

  publish(row: EnrichedAgentHookEventPayload): void {
    this.subscribers.emitStatus(this.facets.stitch(row))
  }

  /** A restated row for window readers only: no transition, so no enriched subscriber runs. */
  republishAsReplay(row: EnrichedAgentHookEventPayload): void {
    this.subscribers.emitStatusToWindow({ ...row, isReplay: true })
  }

  /** A hook row whose clocks alone moved: window readers age it by them; no enriched subscriber runs. */
  republishRenewal(row: EnrichedAgentHookEventPayload): void {
    this.republishAsReplay(this.facets.stitch(row))
  }

  /** Facet-only ticks reach row/window readers, without triggering enriched transition subscribers. */
  republishFacet(paneKey: string): void {
    const row = this.rows.get(paneKey)
    if (!row || row.providerSessionOnly === true) {
      return
    }
    this.subscribers.emitStatusToWindow({ ...this.facets.stitch(row), programStatusOnly: true })
    this.emitUnchangedRow(row)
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
      ...this.facets.stitch(projection),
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
