import { readFile, unlink } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { recordUpdaterLifecycle } from './updater-lifecycle-diagnostics'

/** Written by config/nsis/orca-process-check.nsh when a silent install gives up. */
function updateBlockedMarkerPath(): string | undefined {
  const localAppData = process.env.LOCALAPPDATA
  return localAppData ? join(localAppData, 'Orca', 'update-blocked.txt') : undefined
}

/** Reports once that a silent install gave up blocked, then clears its marker. */
export async function reportUpdateBlockedMarker(
  markerPath: string | undefined = updateBlockedMarkerPath(),
  record: typeof recordUpdaterLifecycle = recordUpdaterLifecycle
): Promise<void> {
  if (!markerPath) {
    return
  }
  let marker: string
  try {
    marker = await readFile(markerPath, 'utf16le')
  } catch {
    return
  }
  const pid = /^\uFEFF?pid=(\d+)\r?$/m.exec(marker)?.[1]
  const image = /^image=(.+?)\r?$/m.exec(marker)?.[1]
  record(
    'update_blocked_by_process',
    {
      ...(pid ? { pid: Number(pid) } : {}),
      // The name only: the full path can hold the user's name.
      ...(image ? { imageName: win32.basename(image) } : {})
    },
    {
      level: 'warn',
      message: 'A silent update installed nothing: a process from the install folder kept running'
    }
  )
  // A marker that cannot be deleted reports again on the next launch.
  await unlink(markerPath).catch(() => {})
}
