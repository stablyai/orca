import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT_NAME = 'chat-temporary'
export const CHAT_FOLDER_NAME = /^[0-9a-f]{32}$/
export const OWNER_MARKER = '.orca-owner'
function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

export function chatTemporaryRoot(stateDirectory: string): string {
  return join(stateDirectory, ROOT_NAME)
}

/** One folder per chat, stable across launches so a restarted agent keeps its environments. */
export async function prepareChatTemporaryFolder(
  stateDirectory: string,
  sessionKey: string
): Promise<string> {
  if (!CHAT_FOLDER_NAME.test(sessionKey)) {
    throw new Error('Invalid temporary storage session key')
  }
  const root = chatTemporaryRoot(stateDirectory)
  const folder = join(root, sessionKey)
  for (const path of [root, folder]) {
    await mkdir(path, { recursive: true, mode: 0o700 })
    if (!(await lstat(path)).isDirectory()) {
      throw new Error('Temporary storage must be a directory, not a symlink')
    }
  }
  try {
    // Exclusive creation never writes through a symlink left in the marker's place.
    await writeFile(join(folder, OWNER_MARKER), sessionKey, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (!hasCode(error, 'EEXIST')) {
      throw error
    }
  }
  return folder
}

export async function ownedByOrca(folder: string, name: string): Promise<boolean> {
  const marker = join(folder, OWNER_MARKER)
  try {
    const info = await lstat(marker)
    // Read only a regular file of the expected size: never a FIFO, a symlink or a large file.
    return info.isFile() && info.size === name.length && (await readFile(marker, 'utf8')) === name
  } catch {
    return false
  }
}
