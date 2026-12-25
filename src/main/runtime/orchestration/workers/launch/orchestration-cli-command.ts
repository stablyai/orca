import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  getConnectionExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'
import { isWslUncPath, toLinuxPath } from '../../../../../shared/file-access/wsl-paths'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'
import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../../shared/app-lifecycle/app-environment'
import { skipsLinuxOrcaCliRename } from '../../../../../shared/cli/orca-cli-command-name'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { AgentSessionExecutionLocation } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'
import {
  readStructuredAgentSessionRecord,
  resolveStructuredWorkerIdentity,
  structuredWorkerSession
} from '../../terminal-authority/structured-sessions/structured-worker-authority'

export type OrchestrationCliCommand = 'orca' | 'orca-dev' | 'orca-ide'

/** Dev builds run the CLI as `orca-dev`; a packaged app, or a process with no app, must not advertise it. */
export function runtimeOrchestrationCliCommand(): OrchestrationCliCommand | undefined {
  return hasAppEnvironment() && !getAppEnvironment().isPackaged() ? 'orca-dev' : undefined
}

function nativeHostOrchestrationCliCommand(
  hostPlatform: NodeJS.Platform = process.platform,
  skipLinuxRename: boolean = skipsLinuxOrcaCliRename(false)
): 'orca' | 'orca-ide' {
  // GNOME's screen reader installs `/usr/bin/orca` on Linux desktops; headless Linux servers keep `orca`.
  return hostPlatform === 'linux' && !skipLinuxRename ? 'orca-ide' : 'orca'
}

/** What a local, non-WSL terminal is told to run; a structured session is always one. */
export function localOrchestrationCliCommand(
  hostPlatform: NodeJS.Platform = process.platform,
  skipLinuxRename?: boolean
): OrchestrationCliCommand {
  return (
    runtimeOrchestrationCliCommand() ??
    nativeHostOrchestrationCliCommand(hostPlatform, skipLinuxRename)
  )
}

export function resolveTerminalOrchestrationCliCommand(args: {
  connectionId: string | null
  isWsl: boolean | null | undefined
  worktreeId: string
  /** Read only when nothing cheaper decides: it searches the project catalog. */
  getProjectRuntime?: () => ProjectExecutionRuntimeResolution | undefined
  runtimeCliCommand?: OrchestrationCliCommand
  hostPlatform?: NodeJS.Platform
  skipLinuxRename?: boolean
}): OrchestrationCliCommand {
  if (args.connectionId) {
    return 'orca'
  }
  if (args.runtimeCliCommand) {
    return args.runtimeCliCommand
  }
  if (args.isWsl === true) {
    return 'orca-ide'
  }
  const hostCliCommand = nativeHostOrchestrationCliCommand(args.hostPlatform, args.skipLinuxRename)
  if (args.isWsl !== null && args.isWsl !== undefined) {
    return hostCliCommand
  }
  const projectRuntime = args.getProjectRuntime?.()
  if (projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'wsl') {
    return 'orca-ide'
  }

  const worktreePath = splitWorktreeIdForFilesystem(args.worktreeId)?.worktreePath
  return worktreePath && isWslUncPath(worktreePath) ? 'orca-ide' : hostCliCommand
}

export type OrchestrationCliTarget = {
  cliCommand: OrchestrationCliCommand
  runsOnNativeWindows: boolean
  /** Present when the target agent is known; absent when unresolved so launch callers can fall back. */
  runsInAntigravity?: boolean
  /** Resolved terminal/session agent when known, used to gate Windows pointer sandbox hints. */
  agent?: string
  /** The agent's workspace folder as its own shell spells it; absent when unresolved or floating. */
  worktreePath?: string
}

/** Prefer a live agent observed during admission over cached PTY fields, falling back to launch agent. */
export function resolveDispatchCliTarget(
  target: OrchestrationCliTarget,
  observedAgent: TerminalAgent | null | undefined,
  fallbackAgent?: string | null
): OrchestrationCliTarget {
  const agent = observedAgent ?? target.agent ?? fallbackAgent ?? undefined
  const runsInAntigravity =
    observedAgent != null
      ? observedAgent === 'antigravity'
      : (target.runsInAntigravity ?? (fallbackAgent ? fallbackAgent === 'antigravity' : undefined))
  return {
    ...target,
    ...(agent ? { agent } : {}),
    ...(runsInAntigravity !== undefined ? { runsInAntigravity } : {})
  }
}

/** Resolve delivery target; re-checks live foreground on reused explicit terminals that may switch provider during readiness wait. */
export async function resolveDeliveryDispatchCliTarget(
  runtime: {
    getTerminalOrchestrationCliTarget(handle: string): OrchestrationCliTarget
    identifyLiveTerminalAgent?(handle: string): Promise<TerminalAgent | null>
  },
  handle: string,
  options: { recheckLiveForeground: boolean; fallbackAgent?: string | null }
): Promise<OrchestrationCliTarget> {
  const observedAgent = options.recheckLiveForeground
    ? await runtime.identifyLiveTerminalAgent?.(handle)
    : null
  return resolveDispatchCliTarget(
    runtime.getTerminalOrchestrationCliTarget(handle),
    observedAgent,
    options.fallbackAgent
  )
}

function unresolvedTerminalCliTarget(): OrchestrationCliTarget {
  return {
    cliCommand: localOrchestrationCliCommand(),
    runsOnNativeWindows: false
  }
}

function resolveStructuredSession(
  handle: string,
  db: OrchestrationDb | null | undefined
): { agent: string | null; location?: AgentSessionExecutionLocation } {
  try {
    const sessionId = parseOrcaSessionAddress(handle)
    const identity = sessionId
      ? { sessionId, agent: null }
      : resolveStructuredWorkerIdentity(handle, db)
    if (!identity) {
      return { agent: null }
    }
    const running = structuredWorkerSession(identity)
    if (running.kind !== 'unverifiable') {
      return { agent: running.record.provider, location: running.record.location }
    }
    const record = readStructuredAgentSessionRecord(identity.sessionId)
    return { agent: identity.agent ?? record?.provider ?? null, location: record?.location }
  } catch {
    return { agent: null }
  }
}

export function resolveRuntimeTerminalOrchestrationCliTarget(
  handle: string,
  source: {
    resolvePtyId: (handle: string) => string | null | undefined
    getPty: (ptyId: string) => RuntimePtyWorktreeRecord | undefined
    getProjectRuntime: (
      pty: RuntimePtyWorktreeRecord
    ) => ProjectExecutionRuntimeResolution | undefined
    getWorkspacePath: (workspaceId: string, hostId: ExecutionHostId) => string | undefined
    orchestrationDb?: OrchestrationDb | null
  }
): OrchestrationCliTarget {
  // A structured session runs in this process: it is told what the structured mail lane types.
  if (isStructuredWorkerHandle(handle) || parseOrcaSessionAddress(handle)) {
    const { agent, location } = resolveStructuredSession(handle, source.orchestrationDb)
    const worktreePath =
      location && source.getWorkspacePath(location.workspaceId, location.executionHostId)
    return {
      cliCommand: localOrchestrationCliCommand(),
      runsOnNativeWindows: process.platform === 'win32',
      ...(agent ? { agent, runsInAntigravity: agent === 'antigravity' } : {}),
      ...(worktreePath
        ? { worktreePath: location.wslDistro ? toLinuxPath(worktreePath) : worktreePath }
        : {})
    }
  }
  let pty: RuntimePtyWorktreeRecord | null = null
  try {
    const ptyId = source.resolvePtyId(handle)
    pty = ptyId ? (source.getPty(ptyId) ?? null) : null
  } catch {
    return unresolvedTerminalCliTarget()
  }
  if (!pty) {
    return unresolvedTerminalCliTarget()
  }
  const terminal = {
    connectionId: pty.connectionId,
    isWsl: pty.isWsl,
    worktreeId: pty.worktreeId,
    getProjectRuntime: () => source.getProjectRuntime(pty)
  }
  const cliCommand = resolveTerminalOrchestrationCliCommand({
    ...terminal,
    runtimeCliCommand: runtimeOrchestrationCliCommand()
  })
  const terminalAgent = pty.foregroundAgent ?? pty.launchAgent ?? pty.launchCommandAgent
  // Native means this host, not SSH or WSL; dev builds name every pane orca-dev, so WSL is resolved without it.
  const runsOnLocalWindows = process.platform === 'win32' && !pty.connectionId
  const runsOnNativeWindows =
    runsOnLocalWindows &&
    (cliCommand === 'orca-dev' ? resolveTerminalOrchestrationCliCommand(terminal) : cliCommand) ===
      'orca'
  const worktreePath = source.getWorkspacePath(
    pty.worktreeId,
    getConnectionExecutionHostId(pty.connectionId)
  )
  return {
    cliCommand,
    runsOnNativeWindows,
    ...(terminalAgent
      ? { agent: terminalAgent, runsInAntigravity: terminalAgent === 'antigravity' }
      : {}),
    ...(worktreePath
      ? {
          worktreePath:
            runsOnLocalWindows && !runsOnNativeWindows ? toLinuxPath(worktreePath) : worktreePath
        }
      : {})
  }
}
