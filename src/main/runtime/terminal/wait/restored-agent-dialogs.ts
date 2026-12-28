import type {
  RuntimePtyWorktreeRecord,
  RuntimeVisibleTerminalState
} from '../records/runtime-terminal-state-records'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'
import { TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS } from './terminal-interactive-probe-budget'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { showsAgentDialog } from './claude-open-dialog-hold'
import { claudeBackgroundShellsOnScreen } from './claude-model-wait-screen'
import {
  selectFreshExplicitAgentStatusRow,
  type RestoredShellsReading
} from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { TerminalScreens } from '../output/terminal-screens'
import type { PtyHookRows } from '../query/pty-hook-rows'
import type { TrustedTerminalScreens } from '../output/trusted-terminal-screens'

export type RestoredAgentDialogsHost = {
  getPty(
    ptyId: string
  ): Pick<RuntimePtyWorktreeRecord, 'lastAgentStatus' | 'lastAgentStatusObservedLive'> | undefined
  prefersProvider(ptyId: string): boolean
  readWaitScreen(ptyId: string): Promise<RuntimeVisibleTerminalState | null | undefined>
}

/** A permission dialog open when the runtime went down is still open after reattach, since no input reached
 *  the pane meanwhile (#35962); its restored hook row stands until a current screen rules the dialog out.
 *  Likewise a Claude lead resting on background shells sends no hook until one ends, so its restored hold
 *  stands until a current screen no longer lists those shells. */
export class RestoredAgentDialogs {
  /** PTYs whose screen has shown no agent dialog since this runtime attached; their restored permission waits are spent. */
  private readonly ruledOut = new Set<string>()
  /** PTYs whose screen has listed no background shells since this runtime attached; their restored holds are spent. */
  private readonly shellsRuledOut = new Set<string>()

  constructor(
    private readonly host: RestoredAgentDialogsHost,
    private readonly hookRows: Pick<PtyHookRows, 'read'>,
    private readonly screens: Pick<
      TerminalScreens,
      'currentProviderFrame' | 'captureProviderFrame'
    >,
    private readonly trustedScreens: Pick<TrustedTerminalScreens, 'read'>
  ) {}

  /** Only a caught-up screen painted without any dialog rules one out; a blank grid may be a seed in flight.
   *  Once ruled out it stays out: later output (a prompt's own echo) outdates the frame, not the answer. */
  mayStand(ptyId: string): boolean {
    if (!this.ruledOut.has(ptyId)) {
      this.ruleOut(ptyId, this.currentLines(ptyId))
    }
    return !this.ruledOut.has(ptyId)
  }

  /** Same latch for a restored background-shell hold; an unread screen is no evidence either way. */
  readBackgroundShells(ptyId: string): RestoredShellsReading {
    if (this.shellsRuledOut.has(ptyId)) {
      return 'gone'
    }
    // Not latched: a reattach can replay an old title.
    if (this.liveTitleSupersedesHold(ptyId)) {
      return 'gone'
    }
    const lines = this.currentLines(ptyId)
    if (!lines?.some((line) => line.trim() !== '')) {
      return 'unread'
    }
    if (claudeBackgroundShellsOnScreen(lines)) {
      return 'listed'
    }
    this.shellsRuledOut.add(ptyId)
    return 'gone'
  }

  /** Reads the screen a restored permission wait stands on (#35962); undefined when none stands. */
  refreshWait(handle: string, ptyId: string): Promise<void> | undefined {
    const join = this.hookRows.read(ptyId, handle)
    const row = join
      ? selectFreshExplicitAgentStatusRow({
          ...join,
          screenMayHoldDialog: () => this.mayStand(ptyId)
        })
      : null
    return row?.restoredUnconfirmed === true ? this.refreshScreen(ptyId) : undefined
  }

  forget(ptyId: string): void {
    this.ruledOut.delete(ptyId)
    this.shellsRuledOut.delete(ptyId)
  }

  /** Reads a screen no current frame covers, for an async boundary about to judge a restored wait. */
  private async refreshScreen(ptyId: string): Promise<void> {
    if (this.ruledOut.has(ptyId)) {
      return
    }
    if (!this.host.prefersProvider(ptyId)) {
      this.ruleOut(ptyId, (await this.host.readWaitScreen(ptyId))?.lines)
      return
    }
    if (!this.screens.currentProviderFrame(ptyId)) {
      await withTimeout(
        this.screens.captureProviderFrame(ptyId),
        TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS,
        null
      )
    }
    this.ruleOut(ptyId, this.currentLines(ptyId))
  }

  private ruleOut(ptyId: string, lines: readonly string[] | null | undefined) {
    if (
      lines?.some((line) => line.trim() !== '') &&
      !showsAgentDialog(lines) &&
      detectTerminalWaitBlockedReason(lines.join('\n')) === null
    ) {
      this.ruledOut.add(ptyId)
    }
  }

  /** A busy title seen live is newer than any restored row; an idle one is Claude's normal title while shells run. */
  private liveTitleSupersedesHold(ptyId: string): boolean {
    const pty = this.host.getPty(ptyId)
    return (
      pty?.lastAgentStatusObservedLive === true &&
      (pty.lastAgentStatus === 'working' || pty.lastAgentStatus === 'permission')
    )
  }

  private currentLines(ptyId: string): readonly string[] | null {
    return this.trustedScreens.read(ptyId)?.lines ?? null
  }
}
