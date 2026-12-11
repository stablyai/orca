import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'

/** Command Code settings files whose `mods.disableAll` stops explicit `--mod` files from loading. */
function modSettingsPaths(env: Readonly<Record<string, string>>, cwd: string): string[] {
  const home = env.HOME ?? env.USERPROFILE
  return [
    ...(home ? [join(home, '.commandcode', 'settings.json')] : []),
    join(cwd, '.commandcode', 'settings.json'),
    join(cwd, '.commandcode', 'settings.local.json')
  ]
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
  for (const path of modSettingsPaths(env, cwd)) {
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
