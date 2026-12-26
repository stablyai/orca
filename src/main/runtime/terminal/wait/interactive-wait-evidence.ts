import type { AgentStatus } from '#shared/agent-status/title/agent-title-core'
import {
  detectExplicitIdleStatusFromTitle,
  detectTerminalWaitBlockedReason,
  resolveAuthoritativeWaitPermission
} from './terminal-wait-detection'
import type { RuntimeTerminalWaitBlockedReason } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { isHeadlessScreenLagging } from './blocked-tail-screen-clear'
import type {
  RuntimeVisibleTerminalState,
  RuntimeHeadlessTerminal
} from '../records/runtime-terminal-state-records'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { RuntimeTerminalAgentStatusSnapshot } from '../query/runtime-terminal-agent-status-query'
import type { TerminalScreens } from '../output/terminal-screens'
import type { RuntimePtyForegroundAgent } from '../lifecycle/runtime-pty-foreground-agent'

export type TerminalWaitPermissionInputs = {
  terminal: RuntimeTerminalAgentStatusSnapshot
  lifecycle: { status: AgentStatus | null; updatedAt: number } | null | undefined
}

export type TerminalInteractiveWaitEvidence = {
  terminal: RuntimeTerminalAgentStatusSnapshot
  explicitStatus: { status: AgentStatus; updatedAt: number } | null
  promptReason: RuntimeTerminalWaitBlockedReason | null
  unconfirmed: boolean
}

export type InteractiveWaitEvidenceHost = {
  getPtyId(handle: string): string
  getPaneAgent(ptyId: string): TerminalAgent | null
  getModel(ptyId: string): RuntimeHeadlessTerminal | undefined
  getOutputSequence(ptyId: string): number
  readWaitScreen(ptyId: string): Promise<RuntimeVisibleTerminalState | null | undefined>
  readInputs(handle: string, ptyId: string, waitText?: string): TerminalWaitPermissionInputs
  getFreshStatus(handle: string, ptyId: string): TerminalInteractiveWaitEvidence['explicitStatus']
  identifyUnowned: RuntimePtyForegroundAgent['identifyUnowned']
}

/** Gathers what a terminal shows and reports about a question its agent is stopped on. */
export class InteractiveWaitEvidence {
  constructor(
    private readonly host: InteractiveWaitEvidenceHost,
    private readonly screens: TerminalScreens
  ) {}

  /** A hand-typed agent's startup dialogs emit no title, so no title transition asked which process owns the pane. */
  read(
    handle: string,
    ptyId: string
  ): TerminalInteractiveWaitEvidence | Promise<TerminalInteractiveWaitEvidence | undefined> {
    // Only an unowned, untitled pane showing a dialog earns a foreground read; others answer synchronously.
    const identity = this.host.identifyUnowned(ptyId, () => {
      const { terminal } = this.host.readInputs(handle, ptyId)
      return (
        terminal.titleStatus === null &&
        detectTerminalWaitBlockedReason(
          this.screens.readLines(ptyId)?.join('\n') ?? terminal.waitText
        ) !== null
      )
    })
    if (!identity) {
      return this.readKnownAgent(handle, ptyId)
    }
    // A timed-out scan cannot rule out a dialog, so it answers unknown rather than none.
    return identity.then((agent) =>
      agent === undefined || this.host.getPtyId(handle) !== ptyId
        ? undefined
        : this.readKnownAgent(handle, ptyId, agent)
    )
  }

  /** Undefined when the pane changed or exited during a screen read; the caller then has no answer. */
  private readKnownAgent(
    handle: string,
    ptyId: string,
    paneAgent: TerminalAgent | null = this.host.getPaneAgent(ptyId)
  ): TerminalInteractiveWaitEvidence | Promise<TerminalInteractiveWaitEvidence | undefined> {
    const readScreen =
      (paneAgent === 'claude' || paneAgent === 'copilot') && this.host.getModel(ptyId) !== undefined
    const immediate = readScreen ? null : this.build(handle, ptyId, 'not-read')
    if (
      immediate &&
      (!immediate.promptReason ||
        !isHeadlessScreenLagging(this.host.getModel(ptyId), this.host.getOutputSequence(ptyId)))
    ) {
      return immediate
    }
    return this.host
      .readWaitScreen(ptyId)
      .then((screen) =>
        this.host.getPtyId(handle) !== ptyId || screen === undefined
          ? undefined
          : this.build(handle, ptyId, readScreen ? screen : 'not-read')
      )
  }

  private build(
    handle: string,
    ptyId: string,
    screen: RuntimeVisibleTerminalState | null | 'not-read'
  ): TerminalInteractiveWaitEvidence {
    const observed = screen !== null && screen !== 'not-read'
    // Why the rendered screen: Claude and Copilot draw dialogs in place, so the raw tail can drop or retain stale rows.
    const { terminal, lifecycle } = this.host.readInputs(
      handle,
      ptyId,
      observed ? screen.lines.join('\n') : undefined
    )
    const explicitStatus = this.host.getFreshStatus(handle, ptyId)
    const confirmedNonPermissionTitle =
      terminal.titleStatusIsLive &&
      (terminal.titleStatus === 'working' ||
        detectExplicitIdleStatusFromTitle(terminal.title ?? '') === 'idle')
    return {
      terminal,
      explicitStatus,
      promptReason: resolveAuthoritativeWaitPermission(
        terminal,
        explicitStatus,
        lifecycle,
        observed
      ),
      // A screen-rendered dialog could not be ruled out: no screen, no hook status, no live working/idle title.
      unconfirmed: screen === null && !explicitStatus && !confirmedNonPermissionTitle
    }
  }
}
