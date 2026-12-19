import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { acquireStreamLease, STREAM_LOCK_STALE_MS } from './android-stream-lease'
import { ensureAdbOk } from './android-adb-result'
import type { AndroidCommandRunner } from './android-command-runner'
import { newScid, scrcpyRemoveForwardArgs } from './scrcpy-server-deploy'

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
  const release = await acquireStreamLease(`${file}.lock`, lost)
  return {
    release,
    async prepareForward(runner: AndroidCommandRunner, adb: string) {
      await release.assertOwned()
      const scid = newScid()
      try {
        const records = new Map<string, string>()
        const prefix = `${basename(file)}.`
        for (const name of await readdir(directory)) {
          if (name.startsWith(prefix)) {
            const match = /^([0-7][0-9a-f]{7})\.[a-f0-9-]{36}\.forward$/.exec(
              name.slice(prefix.length)
            )
            if (match) {
              records.set(join(directory, name), match[1])
            }
          }
        }
        const previous = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') {
            return ''
          }
          throw error
        })
        if (/^[0-7][0-9a-f]{7}$/.test(previous)) {
          records.set(file, previous)
        }
        if (records.size) {
          const sockets = new Set(
            Array.from(records.values(), (id) => `localabstract:scrcpy_${id}`)
          )
          const { stdout } = ensureAdbOk(
            await runner(adb, ['forward', '--list']),
            'List Android forwards'
          )
          for (const row of stdout.trim().split(/\r?\n/)) {
            const [owner, local, remote] = row.trim().split(/\s+/)
            if (owner === serial && /^tcp:\d+$/.test(local) && sockets.has(remote)) {
              await release.assertOwned()
              ensureAdbOk(
                await runner(adb, scrcpyRemoveForwardArgs(serial, Number(local.slice(4)))),
                'Remove abandoned Android forward'
              )
            }
          }
          for (const path of records.keys()) {
            await release.assertOwned()
            await rm(path, { force: true })
          }
        }
      } catch (error) {
        console.warn('Could not restore Android forward tracking. Using a fresh socket.', error)
      }
      await release.assertOwned()
      // A delayed publisher must never replace a successor's recovery record.
      await writeFile(`${file}.${scid}.${randomUUID()}.forward`, '', { mode: 0o600, flag: 'wx' })
      await release.assertOwned()
      return scid
    }
  }
}
