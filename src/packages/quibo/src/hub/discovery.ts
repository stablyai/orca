import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { HUB_FILE, HubConfigError, resolveHubPath } from './schema'

export type HubDiscoveryOptions = {
  env?: NodeJS.ProcessEnv
  cwd?: string
  home?: string
}

function requireHub(root: string, source: string): string {
  if (!existsSync(join(root, HUB_FILE))) {
    throw new HubConfigError(`${source} points at ${root}, which has no ${HUB_FILE}`)
  }
  return root
}

function readPointer(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8').trim() || undefined
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

/** $FACTORY_HUB, else the nearest folder above cwd with a hub file, else ~/.config/factory/hub. */
export function findHubRoot(options: HubDiscoveryOptions = {}): string | undefined {
  const { env = process.env, cwd = process.cwd(), home = homedir() } = options
  if (env.FACTORY_HUB) {
    return requireHub(resolve(cwd, env.FACTORY_HUB), 'FACTORY_HUB')
  }
  let dir = resolve(cwd)
  for (;;) {
    if (existsSync(join(dir, HUB_FILE))) {
      return dir
    }
    const parent = dirname(dir)
    if (parent === dir) {
      break
    }
    dir = parent
  }
  const pointerFile = join(home, '.config', 'factory', 'hub')
  const pointer = readPointer(pointerFile)
  return pointer && requireHub(resolveHubPath(home, pointer), pointerFile)
}
