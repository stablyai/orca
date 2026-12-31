// Links per-chat Antigravity session slots to one shared `bin` (the plugin command launchers agy
// puts on PATH) and `plugin_bin` (downloaded plugin binaries). Launchers and binaries are
// rebuildable, so a slot's own copy gives way to the shared folder.

import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { ANTIGRAVITY_ACP_HOME } from '#shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { ANTIGRAVITY_AGY_CHAT_HOME_FOLDER } from '../orca-home/antigravity-agy-orca-home'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from '../chat/antigravity-chat-home'
import { linkAntigravityFolder } from '../chat/antigravity-chat-user-skills'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { hasErrorCode } from '#shared/errors/errno-code'

// Each folder's place in Orca's data while agy has no app data folder of its own.
const ORCA_FALLBACK_DIRS = { bin: 'agy-bin', plugin_bin: 'agy-plugin-bin' } as const
type AntigravityBinDir = keyof typeof ORCA_FALLBACK_DIRS
export const ANTIGRAVITY_BIN_DIRS = ['bin', 'plugin_bin'] as const satisfies AntigravityBinDir[]
const SWAP_BACKUP_SUFFIX = '.old'

const statSafe = <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((e: unknown) => (isDefinitiveAbsence(e) ? null : Promise.reject(e)))

export const isAntigravityPluginBinBackup = (name: string): boolean =>
  ANTIGRAVITY_BIN_DIRS.some((dir) => name.startsWith(`.${dir}.`)) &&
  name.endsWith(SWAP_BACKUP_SUFFIX)

function targetIsOutsideSlot(slotReal: string, targetReal: string, plat: NodeJS.Platform): boolean {
  const norm = (p: string) => (plat === 'win32' ? p.toLowerCase() : p)
  const rel = relative(norm(slotReal), norm(targetReal))
  return rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)
}

/** Every shared folder a slot's `name` may be linked to: host canonical, Orca-owned homes, fallback. */
function sharedFolderPaths(
  slotDir: string,
  name: AntigravityBinDir,
  userHome: string,
  dataDir?: string
): string[] {
  const slotsParent = dirname(slotDir)
  const resolvedDataDir =
    dataDir ?? (basename(slotsParent) === 'agy-sessions' ? dirname(slotsParent) : undefined)
  const candidates: string[] = []
  if (userHome) {
    candidates.push(join(userHome, '.gemini', 'antigravity-cli', name))
  }
  if (resolvedDataDir) {
    candidates.push(
      join(resolvedDataDir, ORCA_FALLBACK_DIRS[name]),
      join(resolvedDataDir, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME, name),
      join(resolvedDataDir, ANTIGRAVITY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME, name)
    )
  }
  return candidates
}

/** True when any shared `name` folder resolves to or inside the slot's. Fails closed on unexpected
 *  realpath errors so cleanup still strips secrets and never deletes an unreadable alias. */
export async function isCanonicalPluginBinAliasedInSlot(
  slotDir: string,
  name: AntigravityBinDir,
  userHome: string,
  dataDir?: string,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const candidates = sharedFolderPaths(slotDir, name, userHome, dataDir)
  try {
    const slotReal = await statSafe(fs.realpath(join(slotDir, name)))
    if (!slotReal) {
      return false
    }
    const targetReals = await Promise.all(candidates.map((c) => statSafe(fs.realpath(c))))
    return targetReals.some(
      (targetReal) => targetReal !== null && !targetIsOutsideSlot(slotReal, targetReal, platform)
    )
  } catch {
    return true
  }
}

/** Shares canonical `name` (or an Orca-owned fallback outside `agy-sessions` when canonical
 *  is absent) without creating a missing canonical home; swaps legacy slot copies atomically. */
export async function linkAntigravitySlotPluginBin(input: {
  name: AntigravityBinDir
  slotDir: string
  userHome: string
  dataDirectory: string
  canonicalAppDataDir: string
  useCanonical: boolean
  platform: NodeJS.Platform
}): Promise<void> {
  const { name, slotDir, userHome, dataDirectory, canonicalAppDataDir, useCanonical, platform } =
    input
  const target = useCanonical
    ? join(canonicalAppDataDir, name)
    : join(dataDirectory, ORCA_FALLBACK_DIRS[name])
  if (!(await statSafe(fs.lstat(target)))) {
    // Non-recursive for canonical so a vanished canonical dir is never recreated behind MCP sharing.
    await fs.mkdir(target, { recursive: !useCanonical, mode: 0o700 }).catch((e: unknown) => {
      if (!hasErrorCode(e, 'EEXIST') && !isDefinitiveAbsence(e)) {
        throw e
      }
    })
  }
  const link = join(slotDir, name)
  const [targetStat, slotStat] = await Promise.all([
    statSafe(fs.stat(target)),
    statSafe(fs.lstat(link))
  ])
  if (name === 'bin' && slotStat?.isSymbolicLink()) {
    const real = await statSafe(fs.realpath(link))
    const [targetReal, ...shared] = await Promise.all(
      [target, ...sharedFolderPaths(slotDir, name, userHome, dataDirectory)].map((path) =>
        statSafe(fs.realpath(path))
      )
    )
    // Already shared, or a link Orca did not make.
    if (real && (real === targetReal || !shared.includes(real))) {
      return
    }
  }
  let backup: string | null = null
  if (targetStat?.isDirectory() && slotStat?.isDirectory() && !slotStat.isSymbolicLink()) {
    const [slotReal, targetReal] = await Promise.all([
      statSafe(fs.realpath(link)),
      statSafe(fs.realpath(target))
    ])
    if (slotReal && targetReal) {
      if (!targetIsOutsideSlot(slotReal, targetReal, platform)) {
        return
      }
      backup = join(slotDir, `.${name}.${process.pid}-${randomUUID()}${SWAP_BACKUP_SUFFIX}`)
      await fs.rename(link, backup)
    }
  }
  try {
    await linkAntigravityFolder(link, target, platform)
  } catch (error) {
    if (backup) {
      await fs.rename(backup, link).catch(() => undefined)
    }
    throw error
  }
  if (backup) {
    const linked = (await statSafe(fs.lstat(link)))?.isSymbolicLink() === true
    await (
      linked
        ? fs.rm(backup, { recursive: true, force: true, maxRetries: 3 })
        : fs.rename(backup, link)
    ).catch(() => undefined)
  }
}
