import { randomUUID } from 'node:crypto'
import { lstat, open, rename, unlink } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { hasStructuredSessionMarker } from '../../shared/agent-launch/environment/structured-session-marker'
import { lock } from '../../shared/filesystem/file-lock'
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

async function replaceSwitchingFile(path: string, settings: SwitchingSettings): Promise<void> {
  const previous = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return undefined
  })
  if (previous && !previous.isFile()) {
    throw new Error('The account switching path must point to a regular file.')
  }
  const temp = `${path}.${randomUUID()}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(settings, null, 2)}\n`)
    if (previous && process.platform !== 'win32') {
      await handle.chown(previous.uid, previous.gid)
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
  const release = await lock(path, { retries: 2 })
  try {
    const settings = parseSwitchingSettings({
      ...(await readSwitchingFile(path, true)),
      ...(mode !== undefined && { automaticAccountSwitching: mode === 'on' }),
      ...(paused !== undefined && { pausedAccounts: JSON.parse(paused) })
    })
    await replaceSwitchingFile(path, settings)
  } finally {
    await release()
  }
  const result = { path, restartRequired: true }
  console.log(
    json ? JSON.stringify({ ok: true, result }) : `Saved ${path}. Restart the server to apply.`
  )
}
