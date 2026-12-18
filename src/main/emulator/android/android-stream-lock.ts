import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { lock } from '../../../shared/filesystem/file-lock'
import { ensureAdbOk } from './android-adb-result'
import type { AndroidCommandRunner } from './android-command-runner'
import { newScid, scrcpyRemoveForwardArgs } from './scrcpy-server-deploy'

const STREAM_LOCK_STALE_MS = 60_000
function streamLockFile(serial: string) {
  return join(
    homedir(),
    '.orca',
    'android-streams',
    createHash('sha256').update(serial).digest('hex')
  )
}

export async function hasAndroidStreamLock(serial: string): Promise<boolean> {
  try {
    const info = await stat(`${streamLockFile(serial)}.lock`)
    return Date.now() - info.mtimeMs <= STREAM_LOCK_STALE_MS
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

/** All Orca profiles of this OS user share ownership of the ADB encoder. */
export async function lockAndroidStream(serial: string, lost: () => void) {
  const directory = join(homedir(), '.orca', 'android-streams')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const file = streamLockFile(serial)
  let release
  try {
    release = await lock(file, { stale: STREAM_LOCK_STALE_MS, onCompromised: lost })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ELOCKED') {
      throw new Error(
        'Another Orca instance on the device host is streaming this Android device. Connect through that instance, or close its stream and retry.'
      )
    }
    throw error
  }
  return {
    release,
    async prepareForward(runner: AndroidCommandRunner, adb: string) {
      const previous = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          return ''
        }
        throw error
      })
      if (/^[0-7][0-9a-f]{7}$/.test(previous)) {
        const { stdout } = ensureAdbOk(
          await runner(adb, ['forward', '--list']),
          'List Android forwards'
        )
        for (const row of stdout.trim().split(/\r?\n/)) {
          const [owner, local, remote] = row.trim().split(/\s+/)
          if (
            owner === serial &&
            /^tcp:\d+$/.test(local) &&
            remote === `localabstract:scrcpy_${previous}`
          ) {
            ensureAdbOk(
              await runner(adb, scrcpyRemoveForwardArgs(serial, Number(local.slice(4)))),
              'Remove abandoned Android forward'
            )
          }
        }
      }
      // Persist the exact socket before adb can create a mapping that outlives a crashed desktop.
      const scid = newScid()
      const temporary = `${file}.tmp`
      await writeFile(temporary, scid, { mode: 0o600 })
      await rename(temporary, file)
      return scid
    }
  }
}
