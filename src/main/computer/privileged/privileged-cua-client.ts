import { runProcess } from '@orca/process-host'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot
} from '../../worker-threads/worker-thread-entry-path'
import { assertTeamAllowsComputerUse } from '../computer-team-policy'
import { RuntimeClientError } from '../runtime-client-error'
import type { PrivilegedCuaPane } from './privileged-cua-contract'

export async function requestPrivilegedCuaRun(
  pane: PrivilegedCuaPane,
  signal?: AbortSignal
): Promise<{ code: 'operator_action_required' }> {
  assertTeamAllowsComputerUse()
  if (process.platform !== 'darwin' || !['accessibility', 'screenshots'].includes(pane)) {
    throw new RuntimeClientError(
      'operator_presence_unavailable',
      'An enrolled local biometric Mac is required.'
    )
  }
  const layout = currentWorkerEntryLayout(__dirname)
  const checkout = resolveDevCheckoutRoot(layout)
  const root =
    layout.resourcesPath ??
    (checkout ? join(checkout, 'native/computer-use-macos/.build/release') : null)
  const executable = root
    ? join(root, 'Orca Privileged CUA.app/Contents/MacOS/orca-privileged-cua')
    : null
  if (!executable || !existsSync(executable)) {
    throw new RuntimeClientError(
      'operator_presence_unavailable',
      'This runtime has no signed local biometric approval app; headless orcad cannot approve privileged runs.'
    )
  }
  const result = await runProcess({
    program: executable,
    args: ['--request', pane],
    env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
    timeoutMs: 125_000,
    signal,
    killOnOutputLimit: true,
    maxOutputBytes: 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  // Native output is closed metadata; never forward stdout/stderr or a proof to an agent.
  if (
    !result.timedOut &&
    result.code === 0 &&
    result.stdout.trim() === '{"ok":true,"code":"operator_action_required"}'
  ) {
    return { code: 'operator_action_required' }
  }
  const failure = [
    'operator_presence_unavailable',
    'approval_required',
    'cancelled',
    'expired',
    'target_changed'
  ].find((code) => result.stdout.trim() === `{"ok":false,"code":"${code}"}`)
  throw new RuntimeClientError(
    failure ?? 'outcome_unknown',
    'The privileged run did not confirm completion. Verify the Mac directly before any new request; never retry an unknown outcome automatically.'
  )
}
