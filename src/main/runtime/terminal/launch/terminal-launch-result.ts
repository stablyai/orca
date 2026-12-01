import {
  completedProgramExit,
  type CompletedProgramExit
} from '../../../../shared/terminal/pty/launch/terminal-completed-output'
import {
  resolveUnreportedExitCause,
  UNVERIFIED_PROCESS_EXIT_CODE
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { terminalLaunchFacts } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { admitStablePaneAdoption } from '../identity/runtime-terminal-pane-identity'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { recordFreshLaunch } from './launch-evidence'
import {
  copySleepingAgentLaunchConfig,
  resolveLaunchCommandPaneAgent,
  resolveLaunchedAgent
} from './runtime-agent-launch-resolution'

type TerminalSpawnResult = Awaited<ReturnType<NonNullable<RuntimePtyController['spawn']>>>

export function resolveTerminalLaunchResult(
  result: TerminalSpawnResult,
  requested: Pick<
    TerminalCreateOptions,
    'launchConfig' | 'launchAgent' | 'launchToken' | 'title' | 'viewMode' | 'requireFreshPane'
  >
) {
  const stablePaneAdopted = admitStablePaneAdoption(result, requested)
  const adoptedStablePane =
    stablePaneAdopted ||
    result.isReattach === true ||
    result.agentSessionEnsure?.disposition === 'adopted'
  const refused = Boolean(result.agentResumeRefused)
  const owner = result.stablePaneOwner
  const surface =
    result.agentSessionEnsure?.owner.surface ??
    (owner ? { terminalHandle: owner.handle, tabId: owner.tabId, leafId: owner.leafId } : undefined)
  return {
    adoptedStablePane,
    surface,
    launchAgent: refused
      ? undefined
      : (result.launchAgent ?? (adoptedStablePane ? undefined : requested.launchAgent)),
    launchConfig: refused
      ? undefined
      : (result.launchConfig ?? (adoptedStablePane ? undefined : requested.launchConfig)),
    launchToken: refused
      ? undefined
      : (result.launchToken ?? (adoptedStablePane ? undefined : requested.launchToken)),
    effectiveTitle: refused || adoptedStablePane ? null : requested.title,
    effectiveViewMode: refused || adoptedStablePane ? undefined : requested.viewMode
  }
}

/** Returns the agent a fresh launch's command starts; null for an adopted pane, whose process was already running. */
export function recordTerminalLaunchMetadata(
  pty: RuntimePtyWorktreeRecord,
  result: TerminalSpawnResult,
  launch: ReturnType<typeof resolveTerminalLaunchResult>,
  command: string | undefined,
  terminalIdentity?: {
    setPtyLaunchIdentity(
      record: RuntimePtyWorktreeRecord,
      launchToken: string | null,
      launchIncarnationId: string | null
    ): void
  }
): TuiAgent | null {
  const writeLaunchIdentity = (
    record: RuntimePtyWorktreeRecord,
    token: string | null,
    incarnation: string | null
  ) => {
    if (terminalIdentity) {
      terminalIdentity.setPtyLaunchIdentity(record, token, incarnation)
    } else {
      record.launchToken = token
      record.launchIncarnationId = incarnation
    }
  }
  // Its own spawn's count: a reattach or a remote host without one leaves none behind.
  pty.spawnHostTerminalUsage = result.hostTerminalUsage
  if (launch.adoptedStablePane) {
    // A lower owner can supply facts before this runtime has a launch record, unless its launch ended.
    if (!pty.launchConfig && result.launchConfig && pty.launchEvidence?.kind !== 'gone') {
      pty.launchConfig = copySleepingAgentLaunchConfig(result.launchConfig)
    }
    const nextToken = pty.launchToken ?? result.launchToken ?? null
    const nextIncarnation =
      nextToken && !pty.launchIncarnationId ? pty.incarnationId : pty.launchIncarnationId
    writeLaunchIdentity(pty, nextToken, nextIncarnation)
    pty.launchAgent ??= result.launchAgent ?? null
    return null
  }
  pty.launchConfig = launch.launchConfig ? copySleepingAgentLaunchConfig(launch.launchConfig) : null
  const nextToken = launch.launchToken ?? null
  writeLaunchIdentity(pty, nextToken, nextToken ? pty.incarnationId : null)
  pty.launchAgent = launch.launchAgent ?? null
  recordFreshLaunch(pty, {
    agent: pty.launchAgent ?? undefined,
    token: pty.launchToken ?? undefined,
    config: pty.launchConfig ?? undefined
  })
  if (result.agentResumeRefused) {
    pty.launchCommandAgent = null
    return null
  }
  pty.launchCommandAgent = resolveLaunchCommandPaneAgent(command)
  return resolveLaunchedAgent(command, pty.launchAgent)
}

/** A bare code is never read as success: without a cause it stays unknown, as for any exit. */
function completedProgramExitOf(result: TerminalSpawnResult): CompletedProgramExit {
  const code = result.exitCode ?? UNVERIFIED_PROCESS_EXIT_CODE
  return completedProgramExit(result.exitCause ?? resolveUnreportedExitCause(code))
}

export function terminalLaunchPublicFacts(
  result: TerminalSpawnResult,
  adoptedStablePane: boolean,
  pty: RuntimePtyWorktreeRecord | null
) {
  return {
    ...terminalLaunchFacts(result),
    launchConfig: pty?.launchConfig ?? undefined,
    launchAgent: pty?.launchAgent ?? undefined,
    launchToken: pty?.launchToken ?? undefined,
    ...(!adoptedStablePane && result.coldRestore ? { coldRestore: result.coldRestore } : {}),
    ...(result.pid ? { processId: result.pid } : {}),
    ...(result.agentSessionEnsure
      ? { agentSessionDisposition: result.agentSessionEnsure.disposition }
      : {}),
    ...(adoptedStablePane ? { isReattach: true as const } : {}),
    ...(result.programCompleted ? { completedProgram: completedProgramExitOf(result) } : {})
  }
}
