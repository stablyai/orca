// OpenCode 2.x reads no `instructions` from inline or file config; over ACP its only instruction
// sources are AGENTS.md files: the global one in its config folder and the project's. So a chat gets
// a config folder of its own that links every entry of the user's and adds the instructions to the
// global AGENTS.md (checked live on 2.0.16, a fresh-process reopen included).

import { mkdir, link, lstat, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { resolveOpenCodeConfigDirectory } from '#shared/agent-launch/plugins/opencode/opencode-config-directory'
import { copyPath } from '#shared/copy-path'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'

const GLOBAL_INSTRUCTIONS_FILE = 'AGENTS.md'

/** The first release line that drops config `instructions` and reads its config folder's AGENTS.md. */
const OPENCODE_CONFIG_DIR_INSTRUCTIONS_FIRST_VERSION = '2.0.0'

export function openCodeTakesConfigDirInstructions(version: string | null): boolean {
  return (
    version !== null &&
    hasReachedAppVersion(version, OPENCODE_CONFIG_DIR_INSTRUCTIONS_FIRST_VERSION)
  )
}

/** The config folder the child would read without Orca: its own OPENCODE_CONFIG_DIR, else the XDG one. */
export function openCodeSourceConfigDirectory(env: Readonly<Record<string, string>>): string {
  return (
    readEnvironmentVariable(env, 'OPENCODE_CONFIG_DIR')?.trim() ||
    resolveOpenCodeConfigDirectory(env)
  )
}

/** Links a user's entry, never copying through a link of theirs: as `mirrorEntry`, without blocking. */
async function linkEntry(source: string, target: string): Promise<void> {
  const stats = await lstat(source)
  const directory = !stats.isSymbolicLink() && stats.isDirectory()
  if (process.platform !== 'win32') {
    await symlink(source, target, directory ? 'dir' : 'file')
    return
  }
  if (directory) {
    await symlink(source, target, 'junction')
    return
  }
  await link(source, target).catch(() =>
    copyPath(source, target, { force: false, errorOnExist: true })
  )
}

// Followed: a dotfiles setup often links the whole config folder.
async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (stats) => stats.isDirectory(),
    () => false
  )
}

/** Fills the empty `folder` with links to `source`'s entries and an AGENTS.md holding the user's
 *  own global instructions, then `text`. Links keep the user's edits live and send OpenCode's own
 *  writes to their files. */
export async function writeOpenCodeInstructionsConfigDir(
  folder: string,
  source: string,
  text: string,
  predictionPlugin?: string
): Promise<void> {
  const sourceExists = await isDirectory(source)
  // Read by the exact name, as OpenCode does, so the filesystem decides whether `agents.md` counts.
  const own = sourceExists
    ? await readFile(join(source, GLOBAL_INSTRUCTIONS_FILE), 'utf8').catch(() => null)
    : null
  const combined = [own?.trim(), text].filter((part) => part).join('\n\n')
  // Written before any link: an entry whose name folds onto it (`agents.md` on a case-insensitive
  // volume) then collides instead of sending this write into the user's file.
  await writeFile(join(folder, GLOBAL_INSTRUCTIONS_FILE), `${combined}\n`, {
    mode: 0o600,
    flag: 'wx'
  })
  if (predictionPlugin) {
    const plugins = join(folder, 'plugins')
    await mkdir(plugins, { mode: 0o700 })
    await writeFile(join(plugins, 'orca-acp-prediction.js'), predictionPlugin, {
      mode: 0o600,
      flag: 'wx'
    })
    const original = join(source, 'plugins')
    if (await isDirectory(original)) {
      for (const name of await readdir(original)) {
        await linkEntry(join(original, name), join(plugins, name))
      }
    }
  }
  if (!sourceExists) {
    return
  }
  for (const name of await readdir(source)) {
    if (name === GLOBAL_INSTRUCTIONS_FILE || (predictionPlugin && name === 'plugins')) {
      continue
    }
    await linkEntry(join(source, name), join(folder, name)).catch((error: unknown) => {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      const collides = code === 'EEXIST' || code === 'ERR_FS_CP_EEXIST'
      const folded = name.toLowerCase()
      const reserved =
        folded === GLOBAL_INSTRUCTIONS_FILE.toLowerCase() ||
        (predictionPlugin && folded === 'plugins')
      if (!collides || !reserved) {
        throw error
      }
    })
  }
}
