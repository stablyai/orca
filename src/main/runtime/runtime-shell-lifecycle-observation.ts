import type { OrcaRuntimeService } from './orca-runtime'
import type { RuntimeTerminalShow } from '../../shared/terminal/runtime/runtime-terminal-contracts'
import { classifyTerminalProcessInspectionFailure } from '../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import { terminalShellLifecycleObservation } from './terminal-shell-lifecycle-observation'
import { withTimeoutResult } from '../../shared/concurrency/promise-timeout-fallback'

export async function showTerminalWithShellLifecycle(
  runtime: Pick<OrcaRuntimeService, 'showTerminal' | 'getRuntimeId' | 'inspectTerminalProcess'>,
  handle: string
): Promise<RuntimeTerminalShow> {
  const summary = await runtime.showTerminal(handle)
  const runtimeId = runtime.getRuntimeId()
  const unknown = (reason: string) => ({
    ...summary,
    shellLifecycle: terminalShellLifecycleObservation(summary, runtimeId, null, reason)
  })
  if (!summary.ptyId || !summary.incarnationId || !summary.connected || !summary.executionHostId) {
    return unknown('incomplete-identity')
  }
  const options = {
    expectedIncarnationId: summary.incarnationId,
    scanChildProcesses: true,
    includeShellLifecycle: true
  }
  const started = performance.now()
  try {
    const result = await withTimeoutResult(
      runtime.inspectTerminalProcess(handle, options).then(
        (value) => ({ value }),
        (error: unknown) => ({ error })
      ),
      1_000
    )
    if (!result.ok) {
      return unknown('timeout')
    }
    if ('error' in result.value) {
      throw result.value.error
    }
    // The handle may have been rebound while the host was inspecting the shell.
    const current = await runtime.showTerminal(handle).catch((error: unknown) => {
      // A retired PTY handle can fall back to an unavailable renderer graph.
      if (
        error instanceof Error &&
        ['runtime_unavailable', 'terminal_handle_stale'].includes(error.message)
      ) {
        return null
      }
      throw error
    })
    if (
      !current?.connected ||
      current.ptyId !== summary.ptyId ||
      current.incarnationId !== summary.incarnationId ||
      current.executionHostId !== summary.executionHostId ||
      runtime.getRuntimeId() !== runtimeId
    ) {
      return unknown('incarnation-changed')
    }
    return {
      ...summary,
      shellLifecycle: terminalShellLifecycleObservation(
        summary,
        runtimeId,
        result.value.value,
        'old-host',
        performance.now() - started
      )
    }
  } catch (error) {
    const reason = classifyTerminalProcessInspectionFailure(error)
    if (reason) {
      return unknown(reason)
    }
    throw error
  }
}
