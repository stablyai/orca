import { open } from 'node:fs/promises'
import { dirname } from 'node:path'

// Unlike best-effort publication, a failed directory barrier must keep the switch fenced.
// Node cannot fsync a directory handle on Windows.
export async function syncSwitchDirectory(file: string): Promise<void> {
  if (process.platform === 'win32') {
    return
  }
  const dir = await open(dirname(file), 'r')
  try {
    await dir.sync()
  } finally {
    await dir.close()
  }
}
