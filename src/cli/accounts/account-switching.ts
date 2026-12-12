import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, rename, rm, rmdir, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { hasStructuredSessionMarker } from '../../shared/agent-launch/environment/structured-session-marker'
import {
  parseSwitchingSettings,
  readSwitchingFile,
  type SwitchingSettings
} from '../../shared/settings/account-switching-file'
import { getPresentStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { isProcessRunning } from '../runtime/connection/runtime-pid-liveness'

// Only reclaim a dead writer's unique staging directory. A suspended CLI still owns its lock.
async function claimDirectory(directory: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await mkdir(directory, { mode: 0o700 })
      return
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error
      }
    }
    if (attempt === 3) {
      throw new Error(
        `Account switching is locked. Check for a running writer before removing ${directory}.`
      )
    }
    const entries = await readdir(directory).catch(() => [])
    const owner = entries.length === 1 && /^(\d+)-[a-f0-9-]{36}$/.exec(entries[0])
    if (owner && !isProcessRunning(Number(owner[1]))) {
      const abandoned = join(directory, entries[0])
      try {
        if (!(await lstat(abandoned)).isDirectory()) {
          throw new Error('Unexpected entry in the account switching lock directory.')
        }
        await rm(join(abandoned, 'settings.tmp'), { force: true })
        await rmdir(abandoned)
        await rmdir(directory)
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          throw error
        }
      }
      continue
    }
    await delay(100)
  }
}

async function stageSwitchingFile(
  path: string,
  directory: string,
  change: SwitchingSettings
): Promise<void> {
  const previous = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return undefined
  })
  if (previous && !previous.isFile()) {
    throw new Error('The account switching path must point to a regular file.')
  }
  const uid = process.geteuid?.()
  if (previous && uid !== undefined && uid !== 0 && uid !== previous.uid) {
    throw new Error('Only the file owner or root can replace the account switching file.')
  }
  const temp = join(directory, 'settings.tmp')
  const handle = await open(temp, 'wx', 0o600)
  try {
    const settings = { ...(await readSwitchingFile(path, true)), ...change }
    await handle.writeFile(`${JSON.stringify(settings, null, 2)}\n`)
    if (previous && process.platform !== 'win32') {
      const created = await handle.stat()
      if (created.uid !== previous.uid || created.gid !== previous.gid) {
        await handle.chown(previous.uid, previous.gid)
      }
      await handle.chmod(previous.mode & 0o777)
    }
    await handle.close()
    await rename(temp, path)
  } catch (error) {
    await handle.close()
    await unlink(temp)
    throw error
  }
}

export const accountSwitching: CommandHandler = async ({ client, flags, json }) => {
  rejectRemoteSelectionFlags(flags, 'account switching. Run this command on the host.')
  const mode = getPresentStringFlag(flags, 'mode')
  const paused = getPresentStringFlag(flags, 'paused-accounts')
  if (mode === undefined && paused === undefined) {
    const response = await client.call<{ settings: SwitchingSettings }>('settings.get')
    const { automaticAccountSwitching, pausedAccounts } = response.result.settings
    const result = { automaticAccountSwitching, pausedAccounts }
    printResult({ ...response, result }, json, (value) => JSON.stringify(value, null, 2))
    return
  }
  const path = process.env.ORCA_ACCOUNT_SWITCHING_FILE
  if (
    !path ||
    !isAbsolute(path) ||
    hasStructuredSessionMarker() ||
    process.env.ORCA_AGENT_SESSION_ID
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Set ORCA_ACCOUNT_SWITCHING_FILE in a host shell outside an agent session.'
    )
  }
  if (mode !== undefined && mode !== 'on' && mode !== 'off') {
    throw new RuntimeClientError('invalid_argument', '--mode must be on or off')
  }
  const change = parseSwitchingSettings({
    ...(mode !== undefined && { automaticAccountSwitching: mode === 'on' }),
    ...(paused !== undefined && { pausedAccounts: JSON.parse(paused) })
  })
  const directory = `${path}.lock`
  const owner = `${process.pid}-${randomUUID()}`
  await claimDirectory(directory)
  try {
    await mkdir(join(directory, owner), { mode: 0o700 })
  } catch (error) {
    await rmdir(directory)
    throw error
  }
  try {
    await stageSwitchingFile(path, join(directory, owner), change)
  } finally {
    // Release in one rename so a crash after publication never leaves an anonymous lock.
    const retired = `${directory}.${owner}`
    await rename(directory, retired)
    await rmdir(join(retired, owner))
    await rmdir(retired)
  }
  const result = { path, restartRequired: true }
  console.log(
    json ? JSON.stringify({ ok: true, result }) : `Saved ${path}. Restart the server to apply.`
  )
}
