import { MAX_PANE_KEY_LEN } from '#shared/agent-hook-listener/listener-limits'
import type { ProgramStatusFacet } from '#shared/program-status/facet'
import type { UserAttention } from '#shared/program-status/user-attention'
import { parseLegacyNumericPaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { HookStatusRows } from '../rows/hook-status-rows'
import { ProgramStatusFacetStore } from './facet-store'
import { HeldClaudeStops } from './held-claude-stops'
import { PaneTimers } from './pane-timers'
import { deferProgramStatusRecheck } from './program-status-recheck'

const PROGRAM_STATUS_FACET_REPUBLISH_MS = 250

/** Each pane's OSC 7501 facet, and the timers that republish it or re-offer a report that yielded to a hook. */
export class PaneProgramStatus {
  readonly facets = new ProgramStatusFacetStore()
  readonly heldStops: HeldClaudeStops
  /** Retry yielded OSC 7501 reports when hook precedence expires; programs may not resend. */
  private readonly hookSilenceRechecks = new PaneTimers()
  /** Coalesce facet-only ticks that arrive at PTY chunk rate. */
  private readonly republishes = new PaneTimers()

  constructor(
    private readonly aliases: Pick<PaneKeyAliases, 'resolve'>,
    private readonly rows: HookStatusRows,
    private readonly republish: (paneKey: string) => void
  ) {
    this.heldStops = new HeldClaudeStops(this.facets, rows)
  }

  ingestFacet(event: { paneKey: string; facet: ProgramStatusFacet | null }): void {
    const paneKey = this.aliases.resolve(event.paneKey.trim())
    if (
      paneKey.length > MAX_PANE_KEY_LEN ||
      (!parsePaneKey(paneKey) && !parseLegacyNumericPaneKey(paneKey))
    ) {
      return
    }
    const before = this.facets.get(paneKey)
    if (!this.facets.set(paneKey, event.facet)) {
      return
    }
    if (event.facet?.state !== 'working' && event.facet?.state !== 'blocked') {
      this.heldStops.land(paneKey)
    }
    if (before !== undefined && event.facet !== null && before.state === event.facet.state) {
      this.republishes.deferUnlessPending(paneKey, PROGRAM_STATUS_FACET_REPUBLISH_MS, (current) =>
        this.republish(current)
      )
      return
    }
    this.republishes.cancel(paneKey)
    this.republish(paneKey)
  }

  /** Beside the row, so it changes no agent state; false when the pane has no agent row to show it on. */
  setUserAttention(paneKey: string, attention: UserAttention | null): boolean {
    const resolved = this.aliases.resolve(paneKey)
    const row = this.rows.get(resolved)
    if (!row || row.providerSessionOnly === true) {
      return false
    }
    if (this.facets.setUserAttention(resolved, attention)) {
      this.republishes.cancel(resolved)
      this.republish(resolved)
    }
    return true
  }

  deferRecheck<E extends { paneKey: string; tabId?: string }>(recheck: {
    paneKey: string
    yieldedTo: number | undefined
    delayMs: number | undefined
    stillStands?: (paneKey: string) => boolean
    event: E
    reoffer: (event: E) => void
  }): void {
    deferProgramStatusRecheck({
      rechecks: this.hookSilenceRechecks,
      rows: this.rows.state.lastStatusByPaneKey,
      ...recheck
    })
  }

  cancelRecheck(paneKey: string): void {
    this.hookSilenceRechecks.cancel(paneKey)
  }

  /** The program ended with its pane asleep; a pending facet republish still finds the kept row. */
  endForSleep(paneKey: string): void {
    this.facets.delete(paneKey)
    this.heldStops.forget(paneKey)
    this.hookSilenceRechecks.cancel(paneKey)
  }

  forget(paneKey: string): void {
    this.facets.delete(paneKey)
    this.facets.setUserAttention(paneKey, null)
    this.heldStops.forget(paneKey)
    this.hookSilenceRechecks.cancel(paneKey)
    this.republishes.cancel(paneKey)
  }

  move(from: string, toPaneKey: string): void {
    this.facets.move(from, toPaneKey)
    this.heldStops.move(from, toPaneKey)
    this.hookSilenceRechecks.move(from, toPaneKey)
    this.republishes.move(from, toPaneKey)
  }

  clear(): void {
    this.heldStops.clear()
    this.hookSilenceRechecks.clear()
    this.republishes.clear()
    this.facets.clear()
  }
}
