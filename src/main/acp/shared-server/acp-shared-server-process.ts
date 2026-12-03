// Process spawn/exit utilities for a shared ACP server: spawn readiness, stderr redaction, and exit error shaping.
import { spawnProcess } from '@orca/process-host'
import { redactString, redactTextTail } from '../../../shared/observability/redactor'
import {
  spawnManagedProviderProcess,
  STDERR_TAIL_MAX_CHARS,
  type ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import { withProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import { withLostProviderOutcome } from '../../provider-process/provider-process-exit-status'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { AcpAgentExitedError, AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpSharedServerProcess, SpawnAcpSharedServerProcess } from './acp-shared-server-types'

export function startSharedServerProcess(
  launch: ProviderProcessLaunch,
  spawnImpl?: SpawnAcpSharedServerProcess
): AcpSharedServerProcess {
  return (
    spawnImpl?.(launch) ??
    spawnManagedProviderProcess(launch, {
      spawnImpl: spawnProcess,
      site: 'acp-shared-server-teardown'
    })
  )
}

export function awaitSharedServerSpawn(child: AcpSharedServerProcess['child']): Promise<void> {
  return new Promise((resolve) => {
    if (child.pid !== undefined) {
      resolve()
      return
    }
    const done = (): void => {
      child.removeListener('spawn', done)
      child.removeListener('error', done)
      resolve()
    }
    child.once('spawn', done)
    child.once('error', done)
  })
}

export function redactSharedServerStderr(managed: AcpSharedServerProcess): string {
  const tail = managed.stderrTail()
  return (tail.length < STDERR_TAIL_MAX_CHARS ? redactString(tail) : redactTextTail(tail)).trim()
}

export function sharedServerExitError(input: {
  managed: AcpSharedServerProcess
  command: string
  existingError: Error | undefined
  expected: boolean
  exit: ProviderProcessExit
}): Error {
  const stderr = redactSharedServerStderr(input.managed)
  const detail = stderr || `${input.command} exited`
  const err = withProviderSpawnAbsence(
    input.existingError ??
      (input.expected
        ? new AcpConnectionClosedError(detail)
        : new AcpAgentExitedError(detail, stderr)),
    input.managed.spawnAbsence
  )
  withLostProviderOutcome(err, input.exit)
  return err
}
