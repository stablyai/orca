import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { lock } from '../../../shared/filesystem/file-lock'

/** All Orca profiles of this OS user share ownership of the ADB encoder. */
export async function lockAndroidStream(serial: string, lost: () => void) {
  const directory = join(homedir(), '.orca', 'android-streams')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const key = createHash('sha256').update(serial).digest('hex')
  try {
    return await lock(join(directory, key), { stale: 60_000, onCompromised: lost })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ELOCKED') {
      throw new Error(
        'Another Orca instance on the device host is streaming this Android device. Connect through that instance, or close its stream and retry.'
      )
    }
    throw error
  }
}
