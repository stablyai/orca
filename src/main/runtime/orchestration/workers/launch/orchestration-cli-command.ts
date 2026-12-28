import { thisAppPlainOrcaCliLauncher } from '../../../../cli/launchers/this-app-orca-cli-launcher'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'
import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../../shared/app-lifecycle/app-environment'
import { skipsLinuxOrcaCliRename } from '../../../../../shared/cli/orca-cli-command-name'
import type { PaneAgentsPart } from '../../../agent-session/status/pane-agents-part'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'
import {
  readStructuredAgentSessionRecord,
  resolveStructuredWorkerIdentity,
  structuredWorkerSession
} from '../../terminal-authority/structured-sessions/structured-worker-authority'
import type { RuntimeOrchestrationPart } from '../../runtime-orchestration-part'

export type OrcaCliName = 'orca' | 'orca-dev' | 'orca-ide'
/** What an agent is told to run: a name, or this app's launcher by absolute path. */
export type OrchestrationCliCommand = string

/** Dev builds run the CLI as `orca-dev`; a packaged app, or a process with no app, must not advertise it. */
export function runtimeOrchestrationCliCommand(): OrcaCliName | undefined {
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
): OrcaCliName {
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
  runtimeCliCommand?: OrcaCliName
  hostPlatform?: NodeJS.Platform
  skipLinuxRename?: boolean
}): OrcaCliName {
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
  cliCommand: OrcaCliName
  /** `cliCommand` by absolute path; absent on Windows, over SSH, or when the path needs quoting. */
  cliPath?: string
  runsOnNativeWindows: boolean
  /** Present when the target agent is known; absent when unresolved so launch callers can fall back. */
  runsInAntigravity?: boolean
  /** Resolved terminal/session agent when known, used to gate Windows pointer sandbox hints. */
  agent?: string
}

/** How `agent` should run the CLI. Codex runs each command in a login shell, whose profile can drop
 *  Orca's folder from PATH or put another `orca` first, so it gets the path. */
export function agentOrcaCli({
  cliCommand,
  cliPath,
  agent
}: Pick<OrchestrationCliTarget, 'cliCommand' | 'cliPath' | 'agent'>): OrchestrationCliCommand {
  return (agent === 'codex' && cliPath) || cliCommand
}

/** Keeps the name: a Codex rule saved for `orca-ide` covers a path that ends in it, not `orca`. */
function localCliPath(cliCommand: OrcaCliName): Pick<OrchestrationCliTarget, 'cliPath'> {
  const cliPath = thisAppPlainOrcaCliLauncher(cliCommand === 'orca-ide' ? cliCommand : undefined)
  return cliPath ? { cliPath } : {}
}

/** The CLI as the agent of a chat on this host should run it. */
export function chatOrcaCli(sessionId: string): OrchestrationCliCommand {
  const cliCommand = localOrchestrationCliCommand()
  const agent = readStructuredAgentSessionRecord(sessionId)?.provider
  return agentOrcaCli({ cliCommand, ...localCliPath(cliCommand), agent })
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
    parts: {
      agents: Pick<PaneAgentsPart, 'identifyLiveTerminalAgent'>
      orchestration: Pick<RuntimeOrchestrationPart, 'getTerminalOrchestrationCliTarget'>
    }
  },
  handle: string,
  options: { recheckLiveForeground: boolean; fallbackAgent?: string | null }
): Promise<OrchestrationCliTarget> {
  const observedAgent = options.recheckLiveForeground
    ? await runtime.parts.agents.identifyLiveTerminalAgent(handle)
    : null
  return resolveDispatchCliTarget(
    runtime.parts.orchestration.getTerminalOrchestrationCliTarget(handle),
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

export function resolveStructuredSessionAgent(
  handle: string,
  db: OrchestrationDb | null | undefined
): string | null {
  try {
    const sessionId = parseOrcaSessionAddress(handle)
    if (sessionId) {
      const running = structuredWorkerSession({ sessionId })
      return running.kind !== 'unverifiable'
        ? running.record.provider
        : (readStructuredAgentSessionRecord(sessionId)?.provider ?? null)
    }
    const identity = resolveStructuredWorkerIdentity(handle, db)
    if (!identity) {
      return null
    }
    const running = structuredWorkerSession(identity)
    if (running.kind !== 'unverifiable') {
      return running.record.provider
    }
    return identity.agent ?? readStructuredAgentSessionRecord(identity.sessionId)?.provider ?? null
  } catch {
    return null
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
    orchestrationDb?: OrchestrationDb | null
    getStructuredAgent?: (handle: string) => string | null | undefined
  }
): OrchestrationCliTarget {
  // A structured session runs in this process: it is told what the structured mail lane types.
  if (isStructuredWorkerHandle(handle) || parseOrcaSessionAddress(handle)) {
    const agent = source.getStructuredAgent
      ? source.getStructuredAgent(handle)
      : resolveStructuredSessionAgent(handle, source.orchestrationDb)
    const cliCommand = localOrchestrationCliCommand()
    return {
      cliCommand,
      ...localCliPath(cliCommand),
      runsOnNativeWindows: process.platform === 'win32',
      ...(agent ? { agent, runsInAntigravity: agent === 'antigravity' } : {})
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
  return {
    cliCommand,
    ...(pty.connectionId ? {} : localCliPath(cliCommand)),
    // Native means this host, not SSH or WSL; dev builds name every pane orca-dev, so WSL is resolved without it.
    runsOnNativeWindows:
      process.platform === 'win32' &&
      !pty.connectionId &&
      (cliCommand === 'orca-dev'
        ? resolveTerminalOrchestrationCliCommand(terminal)
        : cliCommand) === 'orca',
    ...(terminalAgent
      ? { agent: terminalAgent, runsInAntigravity: terminalAgent === 'antigravity' }
      : {})
  }
}
