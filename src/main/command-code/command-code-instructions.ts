import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'

const MAX_PROJECT_ROOT_DEPTH = 50

/** Command Code settings files whose `mods.disableAll` stops explicit `--mod` files from loading. */
function modSettingsPaths(home: string, projectRoot: string | null): string[] {
  return [
    join(home, '.commandcode', 'settings.json'),
    ...(projectRoot
      ? [
          join(projectRoot, '.commandcode', 'settings.json'),
          join(projectRoot, '.commandcode', 'settings.local.json')
        ]
      : [])
  ]
}

async function hasEntry(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false
  )
}

/** Command Code walks up from `cwd` to the home directory looking for this name. */
async function findUp(start: string, name: string, home: string): Promise<string | null> {
  let dir = start
  for (let depth = 0; depth < MAX_PROJECT_ROOT_DEPTH && dir !== home; depth += 1) {
    if (await hasEntry(join(dir, name))) {
      return dir
    }
    const parent = dirname(dir)
    if (parent === dir) {
      return null
    }
    dir = parent
  }
  return null
}

/** The git root, else the nearest `.commandcode` folder, as Command Code resolves project settings. */
async function resolveProjectRoot(cwd: string, home: string): Promise<string | null> {
  return (await findUp(cwd, '.git', home)) ?? (await findUp(cwd, '.commandcode', home))
}

function disablesAllMods(settings: unknown): boolean {
  if (typeof settings !== 'object' || settings === null || !('mods' in settings)) {
    return false
  }
  const mods = settings.mods
  return (
    typeof mods === 'object' && mods !== null && 'disableAll' in mods && mods.disableAll === true
  )
}

async function modsDisabled(env: Readonly<Record<string, string>>, cwd: string): Promise<boolean> {
  const home = env.HOME ?? env.USERPROFILE ?? homedir()
  for (const path of modSettingsPaths(home, await resolveProjectRoot(cwd, home))) {
    try {
      if (disablesAllMods(JSON.parse(await readFile(path, 'utf8')))) {
        return true
      }
    } catch {
      // An absent or unreadable file leaves mod loading at its normal setting.
    }
  }
  return false
}

// Command Code takes per-chat instructions through a mod's appendSystemPrompt hook. The mod lives
// in this chat's own folder, so concurrent chats never share or replace each other's text.
export const deliverCommandCodeInstructions: AcpInstructionsDelivery = {
  eachStart: true,
  launch: async ({ text, emptyFolder, env, cwd }) => {
    if (await modsDisabled(env, cwd)) {
      return null
    }
    const folder = await emptyFolder()
    const modPath = join(folder, 'orca-instructions.ts')
    const release = () => rm(folder, { recursive: true, force: true }).catch(() => undefined)
    try {
      await writeFile(
        modPath,
        `export default function (cmd) {\n  cmd.hooks({ appendSystemPrompt: () => ${JSON.stringify(text)} })\n}\n`,
        { mode: 0o600 }
      )
      return { args: ['--mod', modPath], release }
    } catch (error) {
      await release()
      throw error
    }
  }
}
