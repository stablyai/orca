import { vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import {
  createRuntime,
  PANE_KEY,
  PTY_ID,
  SECOND_PANE_KEY,
  TERMINAL_HANDLE
} from '../../../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

export const harness = createOrchestrationRpcHarness()
export const INCARNATION = 'mailbox-incarnation'
const WORKING_TITLE = '\x1b]0;⠋ Claude Code\x07'
export const IDLE_TITLE = '\x1b]0;✳ Claude Code\x07'

export function cleanup(): void {
  vi.useRealTimers()
  harness.cleanup()
}

export async function setup(
  mode: 'working' | 'idle' | 'foreign pane' | 'foreign program',
  foregroundGate?: Promise<void>
) {
  const { db } = harness.setup()
  const runtime: OrcaRuntimeService = (await createRuntime(db, { launchAgent: 'claude' })).runtime
  const write = vi.fn((_ptyId: string, _data: string) => true)
  const foreground = mode === 'foreign program' ? 'fzf' : 'claude'
  const inspectProcess = vi.fn(async () => {
    await foregroundGate
    return {
      foregroundProcess: foreground,
      hasChildProcesses: true,
      foregroundObservation: {
        ptyId: PTY_ID,
        ptyIncarnationId: INCARNATION,
        authorityGeneration: 'test',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed' as const,
        source: 'pty-master' as const,
        foregroundKind: 'non-shell' as const,
        processName: foreground
      }
    }
  })
  runtime.setPtyController({
    write,
    kill: () => false,
    getForegroundProcess: async () => foreground,
    supportsForegroundObservation: () => true,
    inspectProcess
  })
  const task = db.createTask({ spec: 'Do the first task' })
  const dispatch = createRootDispatch(
    db,
    task.id,
    TERMINAL_HANDLE,
    mode === 'foreign pane' ? SECOND_PANE_KEY : PANE_KEY,
    undefined,
    `${PTY_ID}:${INCARNATION}`
  )
  vi.useFakeTimers()
  runtime.onPtyData(PTY_ID, mode === 'idle' ? IDLE_TITLE : WORKING_TITLE, 1)
  const mailbox = `dispatch:${dispatch.id}`
  return {
    db,
    dispatch,
    inspectProcess,
    runtime,
    mailbox,
    interrupts: () => write.mock.calls.map(([, data]) => data).filter((data) => data === '\x03'),
    params: {
      from: 'term_coord',
      to: mailbox,
      run: task.run_id,
      subject: 'Pivot',
      interrupt: true
    },
    send: (signal?: AbortSignal, to = mailbox) =>
      harness.call(
        'orchestration.send',
        { from: 'term_coord', to, run: task.run_id, subject: 'Pivot', interrupt: true },
        { runtime, signal }
      )
  }
}
