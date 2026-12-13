import { formatTerminalStartFailure } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { readableWslDistroHoldText } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import type { AgentLaunchRuntime } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { WorktreeStartupLaunch } from '../../../../shared/worktree/creation/launch-types'
import { paneIdentity } from '../../terminal/identity/runtime-terminal-pane-identity'
import type { TerminalCreateOptions } from '../../terminal/launch/terminal-create-options'
import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'
import type {
  WorktreeStartupDraftPaste,
  WorktreeStartupFollowup
} from './runtime-worktree-agent-startup'
import type { StartupPromptDeliveryGuard } from './runtime-worktree-startup-readiness'

/** A startup agent's draft or prompt that never reached it because its caller was refused or ended
 *  once the agent was up. The create has answered by then, so this is how anyone learns of it. */
export type StartupPromptWithheld = {
  worktreeId: string
  /** Absent for a terminal no window shows, which leaves nobody to tell. */
  tabId?: string
  agent: TuiAgent
  /** A prompt that was to be submitted, rather than notes left in the composer. */
  submitted: boolean
}

/** The terminal operations a workspace's startup agent needs. */
export type StartupAgentTerminalPorts = {
  createTerminal: (
    selector: string,
    options: TerminalCreateOptions
  ) => Promise<RuntimeTerminalCreate>
  pasteDraft: (
    handle: string,
    draft: WorktreeStartupDraftPaste,
    onNotPasted: (() => void) | undefined,
    guard?: StartupPromptDeliveryGuard
  ) => void
  /** Resolves false once it is known that its prompt was not sent. */
  sendFollowup: (
    handle: string,
    followup: WorktreeStartupFollowup,
    terminal: RuntimeTerminalCreate,
    guard?: StartupPromptDeliveryGuard
  ) => Promise<boolean> | void
  /** Hears of a draft or prompt withheld because its caller was refused or ended once the agent was up. */
  onPromptWithheld?: (withheld: StartupPromptWithheld) => void
}

/** A trusted create's approval of the agent it starts, asked again after each wait; a throw refuses the effect. */
export function startupEffectApproval(
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'beforeEffect' | 'signal'>
) {
  const assertAllowed = (): void => {
    request.beforeEffect?.()
    request.signal?.throwIfAborted()
  }
  return {
    /** Asked without throwing: true once its caller ended or was refused, so nothing more starts for it. */
    refused: (): boolean => {
      try {
        assertAllowed()
      } catch {
        return true
      }
      return false
    },
    /** The startup terminal's preparation awaits, so its caller is approved again right before the PTY
     *  spawns and, the launch hooks and preparation being awaited after that, before the provider does. */
    spawnOptions: {
      ...(request.signal ? { signal: request.signal } : {}),
      ...(request.beforeEffect
        ? {
            onPtySpawnDispatched: request.beforeEffect,
            onBeforeProviderSpawn: request.beforeEffect
          }
        : {})
    } satisfies Pick<
      TerminalCreateOptions,
      'signal' | 'onPtySpawnDispatched' | 'onBeforeProviderSpawn'
    >,
    /** A draft or follow-up waits for the agent; its caller's approval travels to the write. */
    promptGuard: {
      ...(request.signal ? { signal: request.signal } : {}),
      ...(request.beforeEffect ? { assertBeforePromptWrite: request.beforeEffect } : {})
    } satisfies StartupPromptDeliveryGuard
  }
}

/** What every startup agent's terminal is created with; a surface adds what is its own. */
export function startupAgentTerminalOptions(args: {
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'startupCwd' | 'startupPaneKey'>
  startup: WorktreeStartupLaunch
  launchRuntime?: AgentLaunchRuntime | Error
  createdWithAgent?: TuiAgent
}): TerminalCreateOptions {
  const { request, startup, launchRuntime, createdWithAgent } = args
  return {
    command: startup.command,
    ...(request.startupCwd ? { cwd: request.startupCwd } : {}),
    ...paneIdentity(request.startupPaneKey),
    env: startup.env,
    ...(startup.launchConfig ? { launchConfig: startup.launchConfig } : {}),
    ...(createdWithAgent ? { launchAgent: createdWithAgent } : {}),
    ...(launchRuntime instanceof Error
      ? { startFailure: launchRuntime }
      : launchRuntime
        ? { launchRuntime }
        : {}),
    ...(startup.viewMode ? { viewMode: startup.viewMode } : {}),
    startupCommandDelivery: startup.startupCommandDelivery,
    telemetry: startup.telemetry,
    // Keep failed starts visible in their panes.
    ...(ORCA_LAYOUT_OWNER_IS_MAIN ? { keepPaneOnStartFailure: true as const } : {})
  }
}

/** How starting a created workspace's agent ended. The workspace exists by then, so a caller that ended
 *  or was refused is for the create to report, never an error to throw. A terminal that failed to start
 *  still throws: the create decides what to do with that, as before. */
export type StartupAgentStart =
  | {
      refused: false
      terminal: RuntimeTerminalCreate
      /** Set when a draft or prompt the agent was owed was withheld: its caller could no longer ask for it. */
      warning?: string
    }
  | { refused: true; warning: string }

/** Start the workspace's agent, then hand it the draft or prompt its create owes it. Approval is asked
 *  again right before the PTY spawns, right before its provider does and, once the agent is up, before
 *  anything is pasted into it. */
export async function startStartupAgentTerminal(args: {
  worktreeId: string
  /** The workspace's path, as the create's warnings name it. */
  worktreePath: string
  approval: ReturnType<typeof startupEffectApproval>
  ports: StartupAgentTerminalPorts
  options: TerminalCreateOptions
  onStartupTerminalCreated?: (terminal: RuntimeTerminalCreate) => void
  draftPaste?: WorktreeStartupDraftPaste
  startupFollowup?: WorktreeStartupFollowup
}): Promise<StartupAgentStart> {
  const { worktreeId, worktreePath, approval, ports, options } = args
  let terminal: RuntimeTerminalCreate
  try {
    terminal = await ports.createTerminal(`id:${worktreeId}`, {
      ...options,
      ...approval.spawnOptions,
      ...beforeProviderSpawnOf(options, approval)
    })
  } catch (error) {
    // Nothing started for a caller that ended or was refused while the terminal was prepared.
    if (approval.refused()) {
      return { refused: true, warning: startupAgentNotStartedWarning(worktreePath) }
    }
    throw error
  }
  args.onStartupTerminalCreated?.(terminal)
  /** Approval can change while the agent gets ready. The create has answered by then, so a draft or
   *  prompt its refused or ended caller can no longer ask for is the pane's to say, not a warning of
   *  this create. A draft or prompt that merely never got there stays the console's to report. */
  const reportWithheld = (submitted: boolean, agent: TuiAgent): void => {
    if (approval.refused()) {
      ports.onPromptWithheld?.({
        worktreeId,
        ...(terminal.tabId ? { tabId: terminal.tabId } : {}),
        agent,
        submitted
      })
    }
  }
  // The agent is up; its prompt is still the caller's to have approved.
  const promptWithheld = Boolean(args.draftPaste || args.startupFollowup) && approval.refused()
  if (!promptWithheld) {
    if (args.draftPaste) {
      const { agent } = args.draftPaste
      ports.pasteDraft(
        terminal.handle,
        args.draftPaste,
        () => reportWithheld(false, agent),
        approval.promptGuard
      )
    }
    if (args.startupFollowup) {
      const { agent } = args.startupFollowup
      void Promise.resolve(
        ports.sendFollowup(terminal.handle, args.startupFollowup, terminal, approval.promptGuard)
      ).then((sent) => {
        if (sent === false) {
          reportWithheld(true, agent)
        }
      })
    }
  }
  return {
    refused: false,
    terminal,
    ...(promptWithheld ? { warning: startupPromptNotSentWarning(worktreePath) } : {})
  }
}

/** The terminal's own last check, when its options carry one, still runs ahead of the approval's. */
function beforeProviderSpawnOf(
  options: TerminalCreateOptions,
  approval: Pick<ReturnType<typeof startupEffectApproval>, 'spawnOptions'>
): Pick<TerminalCreateOptions, 'onBeforeProviderSpawn'> {
  const checks = [
    options.onBeforeProviderSpawn,
    approval.spawnOptions.onBeforeProviderSpawn
  ].filter((check): check is () => void => check !== undefined)
  return checks.length > 0
    ? {
        onBeforeProviderSpawn: () => {
          checks.forEach((check) => check())
        }
      }
    : {}
}

/** A terminal that failed to start, as its workspace's create words the failure. */
export function terminalStartFailureText(error: unknown): string {
  return readableWslDistroHoldText(
    formatTerminalStartFailure(error) ?? (error instanceof Error ? error.message : String(error))
  )
}

/** What a created workspace reports once its caller's request ended or was refused. The workspace
 *  itself stays the create's answer, so a retry with the same mutation replays it, not another create. */
export function startupAgentNotStartedWarning(path: string): string {
  return `The startup agent was not started for ${path}: the request that asked for it ended or was refused.`
}

function startupPromptNotSentWarning(path: string): string {
  return `The startup prompt was not sent for ${path}: the request that asked for it ended or was refused.`
}

/** Something a create reports about its terminals joins what it already warns about; it does not fail
 *  the create. Nothing to add leaves the warning as it was. */
export function appendStartupWarning(
  warning: string | undefined,
  added?: string
): string | undefined {
  if (!added) {
    return warning
  }
  const combined = warning ? `${warning} ${added}` : added
  console.warn(`[worktree-create] ${combined}`)
  return combined
}

/** A terminal that failed to start, joining what the create already warns about. */
export function appendStartupFailure(
  warning: string | undefined,
  path: string,
  kind: 'startup' | 'initial',
  error: unknown
): string {
  const failure = `failed to create the ${kind} terminal for ${path}: ${terminalStartFailureText(error)}`
  const combined = warning
    ? `${warning} Also ${failure}`
    : `${failure[0].toUpperCase()}${failure.slice(1)}`
  console.warn(`[worktree-create] ${combined}`)
  return combined
}
