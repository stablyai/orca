import { runProcess } from '@orca/process-host'
import { access } from 'node:fs/promises'
import { currentWorkerEntryLayout } from '../../worker-threads/worker-thread-entry-path'
import { assertTeamAllowsComputerUse } from '../computer-team-policy'
import { RuntimeClientError } from '../runtime-client-error'
import type { PrivilegedCuaPane } from './privileged-cua-contract'
import {
  privilegedCuaExecutable,
  privilegedCuaLaunchFailure,
  privilegedCuaResult
} from './privileged-cua-result'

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
  const executable = privilegedCuaExecutable(currentWorkerEntryLayout(__dirname))
  if (
    !executable ||
    !(await access(executable).then(
      () => true,
      () => false
    ))
  ) {
    throw new RuntimeClientError(
      'operator_presence_unavailable',
      'This runtime has no signed local biometric approval app; headless orcad cannot approve privileged runs.'
    )
  }
  const result = await runProcess({
    // The native NOTE_EXIT watch must observe this requester, not an independent launcher.
    launch: () => null,
    program: executable,
    args: ['--request', pane],
    env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
    timeoutMs: 125_000,
    signal,
    killOnOutputLimit: true,
    maxOutputBytes: 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  }).catch((error: unknown) => {
    throw privilegedCuaLaunchFailure(error)
  })
  // Native output is closed metadata; never forward stdout/stderr or a proof to an agent.
  return privilegedCuaResult(result)
}
