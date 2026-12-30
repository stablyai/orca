import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  evaluateAntigravityDeliveryScreenHold,
  hasAntigravityInteractiveSignalHold,
  isAntigravityConfirmedPermissionScreen,
  isAntigravityMailGuardTarget
} from './antigravity-mail-screen-guard'
import type { AntigravityDeliveryScreenHold } from './antigravity-mail-screen-guard'
import type { PtyHookRows } from '../query/pty-hook-rows'
import type { TrustedTerminalScreens } from '../output/trusted-terminal-screens'

export type AntigravityMailGuardHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getRecipientAgent(ptyId: string): TerminalAgent | null
  getDisplayTitle(ptyId: string): string | null
  /** When the PTY's process started; hook rows at or before it are its predecessor's. */
  getRespawnedAt(ptyId: string): number | undefined
  prefersProvider(ptyId: string): boolean
  isHydrating(ptyId: string): boolean
}

/** Whether an Antigravity pane shows a prompt that typed mail would answer. */
export class AntigravityMailGuard {
  constructor(
    private readonly host: AntigravityMailGuardHost,
    private readonly hookRows: PtyHookRows,
    private readonly trustedScreens: TrustedTerminalScreens
  ) {}

  isTarget(ptyId: string, agent = this.host.getRecipientAgent(ptyId)): boolean {
    const pty = this.host.getPty(ptyId)
    return (
      !!pty &&
      isAntigravityMailGuardTarget({
        paneAgent: isTuiAgent(agent) ? agent : null,
        foregroundAgent: pty.foregroundAgent,
        title: pty.lastOscTitle ?? this.host.getDisplayTitle(ptyId)
      })
    )
  }

  isAwaitingUserInput(ptyId: string, agent: TerminalAgent | null): boolean {
    return (
      this.isTarget(ptyId, agent) &&
      (this.hasSignalHold(ptyId) ||
        isAntigravityConfirmedPermissionScreen(this.trustedScreens.read(ptyId)))
    )
  }

  private hasSignalHold(ptyId: string, allowOccupiedComposer = false): boolean {
    return hasAntigravityInteractiveSignalHold({
      pty: this.host.getPty(ptyId),
      getHookJoin: () => this.hookRows.read(ptyId),
      respawnedAt: this.host.getRespawnedAt(ptyId),
      readTrustedScreen: () => this.trustedScreens.read(ptyId),
      allowOccupiedComposer
    })
  }

  readDeliveryScreenHold(
    ptyId: string,
    agent: TerminalAgent | null
  ): AntigravityDeliveryScreenHold {
    if (!this.isTarget(ptyId, agent)) {
      return null
    }
    if (this.hasSignalHold(ptyId, true)) {
      return 'prompt'
    }
    return evaluateAntigravityDeliveryScreenHold({
      screen: this.trustedScreens.read(ptyId),
      providerSnapshotPreferred: this.host.prefersProvider(ptyId),
      hydrationPending: this.host.isHydrating(ptyId)
    })
  }
}
