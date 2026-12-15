import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

export type TilionLaunch = {
  provider: 'tilion'
  pluginPath: string
  environment: NodeJS.ProcessEnv
}

export async function tilionLaunch(
  environment: NodeJS.ProcessEnv
): Promise<TilionLaunch | { error: string }> {
  if (!environment.TILION_API_KEY?.trim()) {
    return { error: 'Set TILION_API_KEY on the orcad host.' }
  }
  const pluginPath =
    environment.ORCA_TILION_PLUGIN?.trim() ||
    join(homedir(), '.agent-browser', 'tilion', 'index.mjs')
  const readable =
    isAbsolute(pluginPath) &&
    (await access(pluginPath, constants.R_OK).then(
      () => true,
      () => false
    ))
  if (!readable) {
    return { error: 'Set ORCA_TILION_PLUGIN to the absolute path of the Tilion plugin index.mjs.' }
  }
  return { provider: 'tilion', pluginPath, environment }
}
