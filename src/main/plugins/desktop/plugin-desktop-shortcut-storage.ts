import { readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { writePluginFileAtomically } from '../installation/plugin-atomic-file-write'

export const chords = ['P', 'S', 'D', 'R', 'T', 'I', 'O', 'X'].map(
  (letter) => `Ctrl+Alt+Shift+${letter}`
)
const savedBinding = lazyZodSchema(() =>
  z.strictObject({
    key: z.string(),
    command: z.string(),
    root: z.string(),
    chord: z.string().refine((value) => chords.includes(value))
  })
)
export type DesktopShortcut = z.infer<typeof savedBinding>

function shortcutPath(userDataPath: string): string {
  return join(userDataPath, 'plugin-desktop-shortcuts.json')
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

function pendingPath(userDataPath: string): string {
  return `${shortcutPath(userDataPath)}.pending-removals`
}

async function readBindings(userDataPath: string): Promise<DesktopShortcut[] | undefined> {
  const data = await readJson(shortcutPath(userDataPath))
  return z.array(savedBinding).max(chords.length).optional().parse(data)
}

async function pendingRemovals(userDataPath: string): Promise<Set<string>> {
  return new Set(
    z
      .array(z.string())
      .optional()
      .parse(await readJson(pendingPath(userDataPath)))
  )
}

export async function readDesktopShortcuts(userDataPath: string): Promise<DesktopShortcut[]> {
  const saved = await readBindings(userDataPath)
  const pending = await pendingRemovals(userDataPath)
  if (!pending.size) {
    return saved ?? []
  }
  if (!saved) {
    throw new Error('Restore plugin-desktop-shortcuts.json to finish pending shortcut removals.')
  }
  const remaining = await removeBindings(userDataPath, saved, pending)
  await unlink(pendingPath(userDataPath))
  return remaining
}

export function writeDesktopShortcuts(
  userDataPath: string,
  bindings: DesktopShortcut[]
): Promise<void> {
  return writePluginFileAtomically(shortcutPath(userDataPath), JSON.stringify(bindings), {
    mode: 0o600
  })
}

async function removeBindings(
  userDataPath: string,
  saved: DesktopShortcut[],
  keys: Set<string>
): Promise<DesktopShortcut[]> {
  const remaining = saved.filter((binding) => !keys.has(binding.key))
  if (remaining.length !== saved.length) {
    await writeDesktopShortcuts(userDataPath, remaining)
  }
  return remaining
}

export async function removeDesktopShortcuts(userDataPath: string, key: string): Promise<void> {
  try {
    const saved = await readBindings(userDataPath).catch(() => null)
    if (!saved) {
      const pending = await pendingRemovals(userDataPath)
      // A missing file during repair may return with more than the first removed key.
      if (saved === undefined && !pending.size) {
        return
      }
      if (pending.has(key)) {
        return
      }
      pending.add(key)
      await writePluginFileAtomically(pendingPath(userDataPath), JSON.stringify([...pending]), {
        mode: 0o600
      })
      console.warn(
        '[plugins] Repair plugin-desktop-shortcuts.json to finish pending shortcut removals.'
      )
      return
    }
    await removeBindings(userDataPath, saved, new Set([key]))
  } catch (cause) {
    throw new Error(
      'Could not revoke system shortcuts. Check profile permissions, free space and pending shortcut removals before retrying uninstall.',
      { cause }
    )
  }
}
