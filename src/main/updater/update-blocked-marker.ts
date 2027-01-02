import { readFile, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, win32 } from 'node:path'
import { windowsLocalAppDataRoot } from '#shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { recordUpdaterOutcome } from './lifecycle/updater-state'
import { recordUpdaterLifecycle } from './updater-lifecycle-diagnostics'

/** Written by config/nsis/orca-process-check.nsh when a silent install gives up. */
function updateBlockedMarkerPath(): string {
  return join(windowsLocalAppDataRoot(homedir()), 'Orca', 'update-blocked.txt')
}

/** Reports once that a silent install gave up blocked, then clears its marker. */
export async function reportUpdateBlockedMarker(
  markerPath: string = updateBlockedMarkerPath(),
  record: typeof recordUpdaterLifecycle = recordUpdaterLifecycle,
  recordOutcome: typeof recordUpdaterOutcome = recordUpdaterOutcome
): Promise<void> {
  let marker: string
  try {
    marker = await readFile(markerPath, 'utf16le')
  } catch {
    return
  }
  const pid = /^\uFEFF?pid=(\d+)\r?$/m.exec(marker)?.[1]
  const image = /^image=(.+?)\r?$/m.exec(marker)?.[1]
  const file = /^file=(.+?)\r?$/m.exec(marker)?.[1]
  record(
    'update_blocked_by_process',
    {
      ...(pid ? { pid: Number(pid) } : {}),
      // The name only: the full path can hold the user's name.
      ...(image ? { imageName: win32.basename(image) } : {}),
      ...(file ? { file } : {})
    },
    {
      level: 'warn',
      message:
        'A silent update installed nothing: a process or file in the install folder blocked it'
    }
  )
  recordOutcome({
    stage: 'install',
    // The installer does not record who started it.
    trigger: 'unknown',
    result: 'deferred',
    reason: 'blocked_by_process'
  })
  // A marker that cannot be deleted reports again on the next launch.
  await unlink(markerPath).catch(() => {})
}
