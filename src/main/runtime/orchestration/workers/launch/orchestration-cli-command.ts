import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import type { ProjectExecutionRuntimeResolution } from '../../../../../shared/execution-host/project-execution-runtime'
import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../../shared/app-lifecycle/app-environment'
import {
  CLI_COMMAND_NAME,
  CLI_DEV_COMMAND_NAME
} from '../../../../../shared/app-lifecycle/identity/product-identity'

// Kairo names mirror product-identity.json; legacy Orca names stay accepted for older peers.
export type OrchestrationCliCommand = 'kairo' | 'kairo-dev' | 'orca' | 'orca-dev' | 'orca-ide'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: product-identity.test.ts pins these exact names.
export const KAIRO_CLI_COMMAND = CLI_COMMAND_NAME as OrchestrationCliCommand
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: product-identity.test.ts pins these exact names.
export const KAIRO_DEV_CLI_COMMAND = CLI_DEV_COMMAND_NAME as OrchestrationCliCommand

/** Dev builds run the CLI as `kairo-dev`; a packaged app, or a process with no app, must not advertise it. */
export function runtimeOrchestrationCliCommand(): OrchestrationCliCommand | undefined {
  return hasAppEnvironment() && !getAppEnvironment().isPackaged()
    ? KAIRO_DEV_CLI_COMMAND
    : undefined
}

/** What a local, non-WSL terminal is told to run; a structured session is always one. */
export function localOrchestrationCliCommand(): OrchestrationCliCommand {
  return runtimeOrchestrationCliCommand() ?? KAIRO_CLI_COMMAND
}

export function resolveTerminalOrchestrationCliCommand(args: {
  connectionId: string | null
  isWsl: boolean | null | undefined
  worktreeId: string
  /** Read only when nothing cheaper decides: it searches the project catalog. */
  getProjectRuntime?: () => ProjectExecutionRuntimeResolution | undefined
  runtimeCliCommand?: OrchestrationCliCommand
}): OrchestrationCliCommand {
  if (args.connectionId) {
    // SSH hosts run the server's own `orca` shim.
    return 'orca'
  }
  if (args.runtimeCliCommand) {
    return args.runtimeCliCommand
  }
  if (args.isWsl !== null && args.isWsl !== undefined) {
    return KAIRO_CLI_COMMAND
  }
  const projectRuntime = args.getProjectRuntime?.()
  if (projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'wsl') {
    return KAIRO_CLI_COMMAND
  }

  return KAIRO_CLI_COMMAND
}

export type OrchestrationCliTarget = {
  cliCommand: OrchestrationCliCommand
  runsOnNativeWindows: boolean
}

const UNRESOLVED_TERMINAL_CLI_TARGET: OrchestrationCliTarget = {
  cliCommand: KAIRO_CLI_COMMAND,
  runsOnNativeWindows: false
}

export function resolveRuntimeTerminalOrchestrationCliTarget(
  handle: string,
  source: {
    resolvePtyId: (handle: string) => string | null | undefined
    getPty: (ptyId: string) => RuntimePtyWorktreeRecord | undefined
    getProjectRuntime: (
      pty: RuntimePtyWorktreeRecord
    ) => ProjectExecutionRuntimeResolution | undefined
  }
): OrchestrationCliTarget {
  // A structured session runs in this process: it is told what the structured mail lane types.
  if (isStructuredWorkerHandle(handle) || parseOrcaSessionAddress(handle)) {
    return {
      cliCommand: localOrchestrationCliCommand(),
      runsOnNativeWindows: process.platform === 'win32'
    }
  }
  let pty: RuntimePtyWorktreeRecord | null = null
  try {
    const ptyId = source.resolvePtyId(handle)
    pty = ptyId ? (source.getPty(ptyId) ?? null) : null
  } catch {
    return UNRESOLVED_TERMINAL_CLI_TARGET
  }
  if (!pty) {
    return UNRESOLVED_TERMINAL_CLI_TARGET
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
  return {
    cliCommand,
    // Native means this host, not SSH or WSL; dev builds name every pane kairo-dev, so WSL is resolved without it.
    runsOnNativeWindows:
      process.platform === 'win32' &&
      !pty.connectionId &&
      !pty.isWsl &&
      (cliCommand === KAIRO_DEV_CLI_COMMAND
        ? resolveTerminalOrchestrationCliCommand(terminal)
        : cliCommand) === KAIRO_CLI_COMMAND
  }
}
