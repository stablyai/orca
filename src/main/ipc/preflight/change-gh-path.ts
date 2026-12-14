import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import { renameWithWindowsRetry } from '../../filesystem/windows-rename-retry'
import { invalidateGhAccountTokenCache } from '../../github/accounts/gh-account-token'
import { invalidateGhMultiAccountCapability } from '../../github/accounts/gh-capability-state'
import { _resetPreflightCache } from '../../preflight/agent-detection'
import { beginLocalCommandSelection } from '../command-path/command-path-resolver'
import { isLocalGhPath, localGhPathFile } from '../command-path/local-gh-path'
import { showSingleFlightOpenDialog } from '../dialogs/single-flight-open-dialog'
import { isGitHubCli } from './preflight-command-exec'

// Only the native picker can supply a program. Never run a renderer-supplied path.
export async function changeGhPath(
  event: IpcMainInvokeEvent,
  action: 'choose' | 'reset'
): Promise<'changed' | 'cancelled' | 'invalid'> {
  const file = localGhPathFile()
  if (!file) {
    throw new Error('Missing local profile')
  }
  if (action === 'choose') {
    const { canceled, filePaths } = await showSingleFlightOpenDialog(
      {
        properties: ['openFile'],
        ...(process.platform === 'win32'
          ? { filters: [{ name: 'gh.exe', extensions: ['exe'] }] }
          : {})
      },
      BrowserWindow.fromWebContents(event.sender)
    )
    if (canceled) {
      return 'cancelled'
    }
    const binary = filePaths[0]
    if (!isLocalGhPath(binary) || !(await isGitHubCli(binary))) {
      return 'invalid'
    }
    // A concurrent runtime read must see either the previous choice or the complete new one.
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(binary), { mode: 0o600, flag: 'wx' })
      await renameWithWindowsRetry(temporary, file)
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  } else if (action === 'reset') {
    await rm(file, { force: true })
  } else {
    throw new Error('Unknown GitHub CLI path action')
  }

  await beginLocalCommandSelection('gh')(null)
  invalidateGhAccountTokenCache()
  invalidateGhMultiAccountCapability({})
  _resetPreflightCache()
  return 'changed'
}
