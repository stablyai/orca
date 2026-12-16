import { readFile } from 'node:fs/promises'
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

export async function readDesktopShortcuts(userDataPath: string): Promise<DesktopShortcut[]> {
  try {
    const text = await readFile(shortcutPath(userDataPath), 'utf8')
    return z.array(savedBinding).max(chords.length).parse(JSON.parse(text))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
}

export function writeDesktopShortcuts(
  userDataPath: string,
  bindings: DesktopShortcut[]
): Promise<void> {
  return writePluginFileAtomically(shortcutPath(userDataPath), JSON.stringify(bindings), {
    mode: 0o600
  })
}

export async function removeDesktopShortcuts(userDataPath: string, key: string): Promise<void> {
  try {
    const saved = await readDesktopShortcuts(userDataPath)
    const remaining = saved.filter((binding) => binding.key !== key)
    if (remaining.length !== saved.length) {
      await writeDesktopShortcuts(userDataPath, remaining)
    }
  } catch (cause) {
    throw new Error('Could not remove saved system shortcuts. Retry uninstalling the plugin.', {
      cause
    })
  }
}
