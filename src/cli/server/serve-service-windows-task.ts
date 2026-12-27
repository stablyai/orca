import {
  windowsPowerShellPath,
  windowsSystem32Binary
} from '@orca/process-host/windows-system-binary'
import { RuntimeClientError } from '../runtime/connection/types'
import type { ServeServiceRun } from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'

export function powershell(run: ServeServiceRun, script: string): ReturnType<ServeServiceRun> {
  return run(windowsPowerShellPath(), ['-NoProfile', '-NonInteractive', '-Command', script])
}

/** `schtasks /Query` answers in the system's language; the state of Get-ScheduledTask reads the same in all of them. */
export async function readWindowsTaskState(
  run: ServeServiceRun,
  name: string
): Promise<string | null> {
  // A missing task is an ObjectNotFound error, which alone would make PowerShell exit 1.
  const result = await powershell(
    run,
    `$t = Get-ScheduledTask -TaskPath '\\' -TaskName '${name}' -ErrorAction SilentlyContinue -ErrorVariable e; ` +
      "if ($t) { $t.State.ToString(); exit 0 }; if ($e | Where-Object { $_.CategoryInfo.Category -ne 'ObjectNotFound' }) { exit 1 }; 'not registered'; exit 0"
  )
  return result.code === 0 ? result.out.trim() || null : null
}

/** Whether the process now holding this number was created after `time`, so it cannot be the one that recorded it. */
export async function createdAfter(
  run: ServeServiceRun,
  pid: number,
  time: number
): Promise<boolean> {
  const result = await powershell(
    run,
    `[DateTimeOffset]::new((Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CreationDate).ToUnixTimeMilliseconds()`
  )
  return result.code === 0 && Number(result.out.trim()) > time
}

function changeTask(
  run: ServeServiceRun,
  name: string,
  change: '/DISABLE' | '/ENABLE'
): ReturnType<ServeServiceRun> {
  return run(windowsSystem32Binary('schtasks.exe'), ['/Change', '/TN', name, change])
}

/** Fails for a task that stays enabled; a first install has no task to disable. */
export async function disableWindowsTask(run: ServeServiceRun, name: string): Promise<void> {
  const result = await changeTask(run, name, '/DISABLE')
  if (result.code !== 0 && (await readWindowsTaskState(run, name)) !== 'not registered') {
    throw new RuntimeClientError(
      'service_manager_failed',
      `\`schtasks /Change /TN ${name} /DISABLE\` failed: ${result.out.trim() || `exit ${String(result.code)}`}`
    )
  }
}

/** A stop leaves the task disabled, so a failure before the task is replaced or removed enables it again. */
export async function enableWindowsTaskIfItFails(
  run: ServeServiceRun,
  name: string,
  work: () => Promise<void>
): Promise<void> {
  try {
    await work()
  } catch (error) {
    const enabled = await changeTask(run, name, '/ENABLE')
    if (enabled.code === 0 || (await readWindowsTaskState(run, name)) === 'not registered') {
      throw error
    }
    throw new RuntimeClientError(
      'service_manager_failed',
      `${error instanceof Error ? error.message : String(error)} The task also stayed disabled: run \`schtasks /Change /TN ${name} /ENABLE\` to let it start again.`
    )
  }
}
