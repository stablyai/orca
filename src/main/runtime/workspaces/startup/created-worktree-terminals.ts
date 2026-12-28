import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { TerminalCreateOptions } from '../../terminal/launch/terminal-create-options'
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeGraphStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  navigationTargetsHost,
  type RuntimeNavigationTarget
} from '#shared/remote-runtime/session-graph/runtime-navigation'
import type { RuntimeLocalWorktreeTerminalPorts } from './runtime-local-worktree-terminal-startup'
import type {
  WorktreeStartupDraftPaste,
  WorktreeStartupFollowup
} from './runtime-worktree-agent-startup'
import type { StartupFollowupPromptOptions } from './runtime-worktree-startup-readiness'
import type { provisionWorktreeTerminals } from './runtime-worktree-terminal-provisioning'
import { wslUserAct } from './workspace-create-activation'

export type CreatedWorktreeTerminalsHost = {
  getPtyController(): RuntimePtyController | null
  isSetupTabAutoCloseEnabled?(): boolean
  expectSetupTabAutoClose?(worktreeId: string, token: string): void
  getNotifier(): RuntimeNotifier | null
  getGraphStatus(): RuntimeGraphStatus
  hasAuthoritativeWindow(): boolean
  createTerminal(
    selector: string | undefined,
    options: TerminalCreateOptions,
    createdWorktree?: Worktree
  ): ReturnType<RuntimeLocalWorktreeTerminalPorts['createTerminal']>
  pasteStartupDraft(handle: string, draft: WorktreeStartupDraftPaste): void
  deliverStartupFollowup(
    handle: string,
    followup: WorktreeStartupFollowup,
    options: StartupFollowupPromptOptions
  ): Promise<boolean>
  provisionTerminals(
    args: Parameters<typeof provisionWorktreeTerminals>[1],
    createdWorktree?: Worktree
  ): ReturnType<RuntimeLocalWorktreeTerminalPorts['provision']>
}

/** How a workspace being created starts its first terminals. */
export class CreatedWorktreeTerminals {
  constructor(private readonly host: CreatedWorktreeTerminalsHost) {}

  private provisionsInBackground(navigation?: RuntimeNavigationTarget): boolean {
    return (
      navigationTargetsHost(navigation ?? 'host') &&
      (!this.host.getNotifier() ||
        this.host.getGraphStatus() !== 'ready' ||
        !this.host.hasAuthoritativeWindow())
    )
  }

  portsFor(
    args: Pick<TerminalCreateOptions, 'terminalImageViewerSupported' | 'wslUserAct' | 'signal'> & {
      navigation?: RuntimeNavigationTarget
    },
    activate: RuntimeLocalWorktreeTerminalPorts['activate'],
    worktree?: Worktree
  ): RuntimeLocalWorktreeTerminalPorts {
    const { signal } = args
    const launchContext = {
      ...wslUserAct(args),
      ...(args.terminalImageViewerSupported !== undefined
        ? { terminalImageViewerSupported: args.terminalImageViewerSupported }
        : {})
    }
    return {
      canSpawn: Boolean(this.host.getPtyController()?.spawn),
      autoCloses: () => this.host.isSetupTabAutoCloseEnabled?.() === true,
      expectSetupAutoClose: (worktreeId, token) =>
        this.host.expectSetupTabAutoClose?.(worktreeId, token),
      provisionInBackground: () => this.provisionsInBackground(args.navigation),
      createTerminal: (selector, options) =>
        worktree
          ? this.host.createTerminal(selector, { ...options, ...launchContext, signal }, worktree)
          : this.host.createTerminal(selector, { ...options, ...launchContext, signal }),
      pasteDraft: (handle, draft) => this.host.pasteStartupDraft(handle, draft),
      sendFollowup: (handle, followup, terminal) => {
        void this.host.deliverStartupFollowup(handle, followup, {
          terminalCreation: terminal,
          signal
        })
      },
      provision: (options) =>
        this.host.provisionTerminals({ ...options, ...launchContext, signal }, worktree),
      activate
    }
  }
}
