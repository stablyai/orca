import type { runProcess } from '@orca/process-host'
import { join } from 'node:path'
import {
  resolveDevCheckoutRoot,
  type WorkerEntryLayout
} from '../../worker-threads/worker-thread-entry-path'
import { RuntimeClientError } from '../runtime-client-error'

export function privilegedCuaLaunchFailure(error: unknown): RuntimeClientError {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return new RuntimeClientError(
    ['ENOENT', 'EACCES', 'ENOEXEC', 'EPERM'].includes(String(code))
      ? 'operator_presence_unavailable'
      : 'outcome_unknown',
    'The local approval process did not confirm completion. Verify the Mac directly before another request.'
  )
}

export function privilegedCuaExecutable(layout: WorkerEntryLayout): string | null {
  const checkout = resolveDevCheckoutRoot(layout)
  const root = checkout
    ? join(checkout, 'native/computer-use-macos/.build/release')
    : layout.resourcesPath
  return root ? join(root, 'Orca Privileged CUA.app/Contents/MacOS/orca-privileged-cua') : null
}

export function privilegedCuaResult(result: Awaited<ReturnType<typeof runProcess>>): {
  code: 'operator_action_required'
} {
  const lines = result.stdout.trim().split('\n')
  const dispatched = lines[0] === '{"phase":"dispatching"}'
  const terminal = dispatched ? lines[1] : lines[0]
  if (
    dispatched &&
    lines.length === 2 &&
    !result.timedOut &&
    result.code === 0 &&
    terminal === '{"ok":true,"code":"operator_action_required"}'
  ) {
    return { code: 'operator_action_required' }
  }
  const failure =
    !dispatched && lines.length === 1
      ? [
          'operator_presence_unavailable',
          'approval_required',
          'cancelled',
          'expired',
          'target_changed',
          'policy_denied',
          'enrollment_recovery_required'
        ].find((code) => terminal === `{"ok":false,"code":"${code}"}`)
      : undefined
  throw new RuntimeClientError(
    failure ??
      (!dispatched && !result.stdout.trim() ? 'operator_presence_unavailable' : 'outcome_unknown'),
    'The privileged run did not confirm completion. Verify the Mac directly; never retry an unknown outcome automatically.'
  )
}
