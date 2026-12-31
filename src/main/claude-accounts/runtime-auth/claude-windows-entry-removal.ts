import { isWslUncPath } from '#shared/file-access/wsl-paths'
import {
  loadWindowsSecurityAsync,
  type WindowsSecurityAddon
} from '#shared/secure-storage/windows-security-addon'
import {
  claudeWindowsEntryName,
  isRefusedByWindows,
  MAX_PIECES,
  pieceList,
  readText
} from './claude-windows-credentials'

/** Every saved part of one entry: the parts that make it a login, then its pieces. */
async function savedParts(
  addon: Pick<WindowsSecurityAddon, 'readGenericCredentialAsync'>,
  name: string
): Promise<{ login: string[]; pieces: string[] }> {
  try {
    const [whole, list] = await Promise.all(
      [name, `${name}#m`].map((part) => readText(addon, part))
    )
    const count = pieceList(list ?? null)?.count ?? 0
    const pieces: string[] = []
    for (let index = 0; index < MAX_PIECES; index += 1) {
      const piece = `${name}#${index}`
      if ((await readText(addon, piece)) !== null) {
        pieces.push(piece)
      } else if (index >= count) {
        break
      }
    }
    return {
      // The list wins over a whole entry, so the login in use goes last.
      login: [...(whole === null ? [] : [name]), ...(list === null ? [] : [`${name}#m`])],
      pieces
    }
  } catch (error) {
    if (isRefusedByWindows(error)) {
      return { login: [], pieces: [] }
    }
    throw error
  }
}

/** Deletes the login Claude keeps in Credential Manager for exactly this folder. `onGone` runs once
 *  Claude no longer finds it; a later failure left only pieces behind. */
export async function deleteClaudeWindowsEntry(
  configDir: string,
  onGone?: () => void
): Promise<void> {
  // Without a folder the name would be the computer's own login.
  if (process.platform !== 'win32' || !configDir || isWslUncPath(configDir)) {
    return
  }
  const security = await loadWindowsSecurityAsync()
  if ('error' in security) {
    return
  }
  const name = claudeWindowsEntryName(configDir)
  const { login, pieces } = await savedParts(security.addon, name)
  if (pieces.length > 0) {
    // Left by an interrupted save; from here on this mark means a newer one.
    await security.addon.deleteGenericCredentialAsync(`${name}#p`).catch(() => {})
  }
  for (const part of login) {
    await security.addon.deleteGenericCredentialAsync(part)
  }
  onGone?.()
  for (const part of pieces) {
    // A running Claude sets `#p` before it writes pieces and `#m` after: these are a newer login's.
    if (
      (await readText(security.addon, `${name}#p`)) !== null ||
      (await readText(security.addon, `${name}#m`)) !== null
    ) {
      return
    }
    await security.addon.deleteGenericCredentialAsync(part)
  }
}
