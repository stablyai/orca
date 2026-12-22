import { pathEnvRelativeTo } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { resolveCodexCommandAsync } from '../../../codex-cli/command'
import { readWindowsDiscoveryPath } from '../../../pty/environment/windows-app-path'
import {
  assertStructuredAgentResolutionCurrent,
  resolutionSignal,
  resolveAgainAfterRefreshOnMissingProgram,
  type StructuredAgentCommand,
  type StructuredAgentResolutionOperation
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import type { CodexStructuredLaunchPartDeps } from './codex-structured-launch-resolution'

export type CodexStructuredInvocationDeps = Pick<
  CodexStructuredLaunchPartDeps,
  'resolveCommand'
> & {
  signal?: AbortSignal
  operation?: StructuredAgentResolutionOperation
  /** Fresh spawn environment, never persisted in the session record. */
  resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
  /** Refresh after a missing binary; absence disables retry. */
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  /** Resolve relative PATH entries from the spawn directory; defaults to Orca's cwd. */
  resolveWorkingDirectory?: () => Promise<string> | string
}

/** The resolver's own shape, so a renamed field can't silently read as absent. */
export type CodexStructuredInvocation = StructuredAgentCommand & {
  environment: NodeJS.ProcessEnv | undefined
}

/** Keep session launches and catalog probes on the same binary/environment resolution path. */
export function resolveCodexStructuredInvocation(
  deps: CodexStructuredInvocationDeps
): Promise<CodexStructuredInvocation> {
  return resolveAgainAfterRefreshOnMissingProgram(
    () => readCodexStructuredInvocation(deps),
    deps.refreshEnvironmentAfterMiss,
    {
      env: ({ environment }) => environment,
      cwd: deps.resolveWorkingDirectory,
      signal: resolutionSignal(deps.signal, deps.operation)
    },
    deps.operation
  )
}

async function readCodexStructuredInvocation(
  deps: CodexStructuredInvocationDeps
): Promise<CodexStructuredInvocation> {
  const signal = resolutionSignal(deps.signal, deps.operation)
  assertStructuredAgentResolutionCurrent(deps.operation)
  const environment = await waitForPromiseWithSignal(
    Promise.resolve(deps.resolveEnvironment?.()),
    signal
  )
  assertStructuredAgentResolutionCurrent(deps.operation)
  const cwd = await waitForPromiseWithSignal(
    Promise.resolve(deps.resolveWorkingDirectory?.()),
    signal
  )
  assertStructuredAgentResolutionCurrent(deps.operation)
  signal?.throwIfAborted()
  const pathEnv = pathEnvRelativeTo(
    readWindowsDiscoveryPath(environment) ?? environment?.PATH ?? environment?.Path,
    cwd ?? process.cwd()
  )
  const homePath = environment?.HOME ?? environment?.USERPROFILE
  const options = {
    pathEnv,
    ...(homePath ? { homePath } : {}),
    ...(signal ? { signal } : {})
  }
  const invocation = deps.resolveCommand
    ? await waitForPromiseWithSignal(Promise.resolve(deps.resolveCommand(options)), signal)
    : { command: await resolveCodexCommandAsync(options), prefixArgs: [] }
  return { ...invocation, environment }
}
