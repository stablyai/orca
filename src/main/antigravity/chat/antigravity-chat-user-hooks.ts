import { join } from 'node:path'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  readBoundedUserFile,
  removeContainedSubdirectoryFile,
  writeBoundedUserBytes
} from '../orca-home/antigravity-orca-home-config-sync'
import { removeInstalledConfig } from '../hooks/hooks-json-bundle'

/** agy runs a hook in the folder holding its hooks.json, so each copied command first returns to the user's. */
function inUserFolder(command: string, folder: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') {
    return `cd ${quotePosixShell(folder)} || exit\n${command}`
  }
  // agy's `cmd /c` breaks nested quotes; `cd` takes spaces unquoted. agy expands only a leading `~`.
  const path = folder.replace(/[&^()]/g, '^$&')
  return `cd /d ${path}&& ${command.replace(/^~(?=[\\/]|$)/, '%USERPROFILE%')}`
}

export function antigravityChatHooksJson(
  raw: string,
  folder: string,
  platform: NodeJS.Platform
): string {
  const config = parseJsonWithoutByteOrderMark(raw)
  if (!isPlainRecord(config)) {
    throw new Error('hooks.json is not an object')
  }
  const { config: cleaned } = removeInstalledConfig(config, raw) // chats report status over ACP
  return JSON.stringify(cleaned, (key, value: unknown) =>
    key.toLowerCase() === 'command' && typeof value === 'string' && value
      ? inUserFolder(value, folder, platform)
      : value
  )
}

/** Never fails the launch; a missing or broken file leaves the chat without hooks, as in a terminal. */
export async function copyAntigravityUserHooks(
  chatHome: string,
  userHome: string,
  assertCurrent?: () => void
): Promise<void> {
  const folder = join(userHome, '.gemini', 'config')
  try {
    const bytes = await readBoundedUserFile(join(folder, 'hooks.json'))
    if (bytes) {
      const json = antigravityChatHooksJson(bytes.toString('utf8'), folder, process.platform)
      await writeBoundedUserBytes(
        chatHome,
        'config',
        'hooks.json',
        Buffer.from(json),
        assertCurrent
      )
      return
    }
  } catch (error) {
    assertCurrent?.()
    // A JSON error quotes the file, which may hold secrets.
    console.warn(
      '[antigravity] user hooks not copied into the chat home:',
      error instanceof SyntaxError ? 'invalid JSON' : error
    )
  }
  await removeContainedSubdirectoryFile(chatHome, 'config', 'hooks.json', assertCurrent).catch(
    (error: unknown) => {
      assertCurrent?.()
      console.warn('[antigravity] old user hooks kept in the chat home:', error)
    }
  )
}
