import { lstatSync, readdirSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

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

export async function listClaudeProfileHomesAsync(
  dataRoot: string,
  options: { rejectUnknown?: boolean } = {}
): Promise<string[]> {
  const root = join(dataRoot, 'claude-profiles')
  const skipMissing = (error: unknown): null => {
    if (options.rejectUnknown && !isDefinitiveAbsence(error)) {
      throw error
    }
    return null
  }
  const ids = (await readdir(root).catch(skipMissing)) ?? []
  const homes = await Promise.all(
    ids.map(async (id) => {
      const home = join(root, id, 'home')
      const info = await lstat(home).catch(skipMissing)
      return info?.isDirectory() ? home : null
    })
  )
  return homes.filter((home) => home !== null)
}
