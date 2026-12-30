import type {
  RuntimePtyWorktreeRecord,
  RuntimeVisibleTerminalState
} from '../records/runtime-terminal-state-records'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'
import { TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS } from './terminal-interactive-probe-budget'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import { showsAgentDialog } from './claude-open-dialog-hold'
import {
  claudeBackgroundShellsOnScreen,
  claudeFooterHidesShellCount
} from './claude-model-wait-screen'
import { showsOpenClaudeMenu } from './claude-open-menu'
import {
  selectFreshExplicitAgentStatusRow,
  type RestoredShellsReading
} from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { TerminalScreens } from '../output/terminal-screens'
import type { PtyHookRows } from '../query/pty-hook-rows'
import type { TrustedTerminalScreens } from '../output/trusted-terminal-screens'

/** Output outdates a frame at once, so a pane that prints constantly is not captured on every read. */
const SHELL_SCREEN_RENEWAL_MS = 60_000

export type RestoredAgentDialogsHost = {
  getPty(
    ptyId: string
  ): Pick<RuntimePtyWorktreeRecord, 'lastAgentStatus' | 'lastAgentStatusObservedLive'> | undefined
  prefersProvider(ptyId: string): boolean
  readWaitScreen(ptyId: string): Promise<RuntimeVisibleTerminalState | null | undefined>
  /** A screen a status read asked for landed and changed what the hold shows. */
  shellsReadingChanged(ptyId: string): void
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
  /** When a screen last listed each PTY's background shells; later output outdates the frame, not the time. */
  private readonly shellsListedAt = new Map<string, number>()
  /** When each PTY last asked for a screen; a request that brings none must not repeat on every read. */
  private readonly shellScreenRequestedAt = new Map<string, number>()
  private readonly shellScreenRequests = new Set<string>()

  constructor(
    private readonly host: RestoredAgentDialogsHost,
    private readonly hookRows: Pick<PtyHookRows, 'read'>,
    private readonly screens: Pick<
      TerminalScreens,
      'currentProviderFrame' | 'captureProviderFrame' | 'lateProviderFrame'
    >,
    private readonly trustedScreens: Pick<TrustedTerminalScreens, 'read' | 'catchUp'>
  ) {}

  /** Only a caught-up screen painted without any dialog rules one out; a blank grid may be a seed in flight.
   *  Once ruled out it stays out: later output (a prompt's own echo) outdates the frame, not the answer. */
  mayStand(ptyId: string): boolean {
    if (!this.ruledOut.has(ptyId)) {
      this.ruleOut(ptyId, this.currentLines(ptyId))
    }
    return !this.ruledOut.has(ptyId)
  }

  /** Same latch for a restored background-shell hold; an unread screen repeats when the shells were last listed.
   *  Status readers are synchronous, so a pane no current screen covers asks for one, judged as it lands. */
  readBackgroundShells(ptyId: string): RestoredShellsReading {
    if (this.shellsRuledOut.has(ptyId)) {
      return 'gone'
    }
    // Not latched: a reattach can replay an old title.
    // The listing time stays: an idle title next brings back the hold it dated.
    if (this.liveTitleSupersedesHold(ptyId)) {
      return 'gone'
    }
    const now = Date.now()
    const listedAt = this.shellsListedAt.get(ptyId) ?? null
    const screen = this.trustedScreens.read(ptyId)
    if (!screen) {
      const requestedAt = this.shellScreenRequestedAt.get(ptyId)
      if (
        (listedAt === null || now - listedAt >= SHELL_SCREEN_RENEWAL_MS) &&
        (requestedAt === undefined || now - requestedAt >= SHELL_SCREEN_RENEWAL_MS)
      ) {
        this.requestShellScreen(ptyId, now)
      }
      return { listedAt }
    }
    // A menu or the transcript covers the footer; closing it shows the count again.
    if (!screen.lines.some((line) => line.trim() !== '') || showsOpenClaudeMenu(screen)) {
      return { listedAt }
    }
    if (claudeBackgroundShellsOnScreen(screen.lines, screen.tailRows)) {
      this.shellsListedAt.set(ptyId, now)
      return { listedAt: now }
    }
    // The `?` shortcut list or a narrow pane hides the count; it shows again once there is room.
    if (claudeFooterHidesShellCount(screen.lines, screen.tailRows)) {
      return { listedAt }
    }
    this.shellsListedAt.delete(ptyId)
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
    this.shellsListedAt.delete(ptyId)
    this.shellScreenRequestedAt.delete(ptyId)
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

  /** One request per pane at a time, however many status readers ask; judged when its screen lands, however late. */
  private requestShellScreen(ptyId: string, now: number): void {
    if (this.shellScreenRequests.has(ptyId)) {
      return
    }
    this.shellScreenRequests.add(ptyId)
    this.shellScreenRequestedAt.set(ptyId, now)
    const before = this.shellsReading(ptyId)
    void this.landScreen(ptyId)
      .then(() => {
        // Judged as it lands: output before the next status read would outdate it unseen.
        this.readBackgroundShells(ptyId)
        if (this.shellsReading(ptyId) !== before) {
          this.host.shellsReadingChanged(ptyId)
        }
      })
      .catch(() => undefined)
      .finally(() => this.shellScreenRequests.delete(ptyId))
  }

  private async landScreen(ptyId: string): Promise<void> {
    if (!this.host.prefersProvider(ptyId)) {
      return this.trustedScreens.catchUp(ptyId)
    }
    if (!(await this.screens.captureProviderFrame(ptyId))) {
      await this.screens.lateProviderFrame(ptyId)
    }
  }

  /** What a publication shows for the hold: spent, listed, listed too long ago to stand, or not yet listed. */
  private shellsReading(ptyId: string): 'gone' | 'listed' | 'expired' | 'unlisted' {
    if (this.shellsRuledOut.has(ptyId)) {
      return 'gone'
    }
    const listedAt = this.shellsListedAt.get(ptyId)
    if (listedAt === undefined) {
      return 'unlisted'
    }
    return Date.now() - listedAt <= AGENT_STATUS_STALE_AFTER_MS ? 'listed' : 'expired'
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
