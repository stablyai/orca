import { lstatSync, readdirSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'

/** Exclude linked history directories to avoid reading them twice. */
export function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

export function listClaudeProfileHomes(dataRoot: string): string[] {
  const root = join(dataRoot, 'claude-profiles')
  let ids: string[]
  try {
    ids = readdirSync(root)
  } catch {
    return []
  }
  return ids.map((id) => join(root, id, 'home')).filter(isDirectory)
}

async function profileHomes(root: string, layout: 'home' | 'auth'): Promise<string[]> {
  const stat = (path: string) => lstat(path).catch(() => null)
  if (layout === 'auth' && !(await stat(root))?.isDirectory()) {
    return []
  }
  const ids = await readdir(root).catch(() => [])
  const homes = await Promise.all(
    ids.map(async (id) => {
      const parent = join(root, id)
      if (
        layout === 'auth' &&
        (!(await stat(parent))?.isDirectory() ||
          !(await stat(join(parent, 'profile.json')))?.isFile())
      ) {
        return null
      }
      const home = join(parent, layout)
      return (await stat(home))?.isDirectory() ? home : null
    })
  )
  return homes.filter((home) => home !== null)
}

export async function listClaudeProfileHomesAsync(dataRoot: string): Promise<string[]> {
  const [current, legacy] = await Promise.all([
    profileHomes(join(dataRoot, 'claude-profiles'), 'home'),
    profileHomes(join(dataRoot, 'claude-accounts'), 'auth')
  ])
  return [...current, ...legacy]
}
