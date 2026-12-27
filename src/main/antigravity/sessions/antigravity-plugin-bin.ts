// Links per-chat Antigravity session slots to one shared `plugin_bin` folder so CLI-backed
// plugins are downloaded once instead of once per slot.

import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { ANTIGRAVITY_ACP_HOME } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { ANTIGRAVITY_AGY_CHAT_HOME_FOLDER } from '../orca-home/antigravity-agy-orca-home'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from '../chat/antigravity-chat-home'
import { linkAntigravityFolder } from '../chat/antigravity-chat-user-skills'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { hasErrorCode } from '../../../shared/errors/errno-code'

export const ANTIGRAVITY_PLUGIN_BIN_DIR = 'plugin_bin'
const ORCA_FALLBACK_PLUGIN_BIN_DIR = 'agy-plugin-bin'
const SWAP_BACKUP_PREFIX = `.${ANTIGRAVITY_PLUGIN_BIN_DIR}.`
const SWAP_BACKUP_SUFFIX = '.old'

const statSafe = <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((e: unknown) => (isDefinitiveAbsence(e) ? null : Promise.reject(e)))

export const isAntigravityPluginBinBackup = (name: string): boolean =>
  name.startsWith(SWAP_BACKUP_PREFIX) && name.endsWith(SWAP_BACKUP_SUFFIX)

function targetIsOutsideSlot(slotReal: string, targetReal: string, plat: NodeJS.Platform): boolean {
  const norm = (p: string) => (plat === 'win32' ? p.toLowerCase() : p)
  const rel = relative(norm(slotReal), norm(targetReal))
  return rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)
}

/** True when any shared `plugin_bin` folder (host canonical, Orca-owned homes, or Orca fallback)
 *  resolves to or inside `slotPluginBin`. Fails closed on unexpected realpath errors so cleanup
 *  still strips secrets and never deletes an unreadable alias. */
export async function isCanonicalPluginBinAliasedInSlot(
  slotPluginBin: string,
  userHome: string,
  dataDir?: string,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const slotDir = dirname(slotPluginBin)
  const slotsParent = dirname(slotDir)
  const resolvedDataDir =
    dataDir ?? (basename(slotsParent) === 'agy-sessions' ? dirname(slotsParent) : undefined)
  const candidates: string[] = []
  if (userHome) {
    candidates.push(join(userHome, '.gemini', 'antigravity-cli', ANTIGRAVITY_PLUGIN_BIN_DIR))
  }
  if (resolvedDataDir) {
    candidates.push(
      join(resolvedDataDir, ORCA_FALLBACK_PLUGIN_BIN_DIR),
      join(
        resolvedDataDir,
        ANTIGRAVITY_AGY_CHAT_HOME_FOLDER,
        ANTIGRAVITY_ACP_HOME,
        ANTIGRAVITY_PLUGIN_BIN_DIR
      ),
      join(
        resolvedDataDir,
        ANTIGRAVITY_CHAT_HOME_FOLDER,
        ANTIGRAVITY_ACP_HOME,
        ANTIGRAVITY_PLUGIN_BIN_DIR
      )
    )
  }
  if (candidates.length === 0) {
    return false
  }
  try {
    const slotReal = await statSafe(fs.realpath(slotPluginBin))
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

/** Shares canonical `plugin_bin` (or an Orca-owned fallback outside `agy-sessions` when canonical
 *  is absent) without creating a missing canonical home; swaps legacy slot copies atomically. */
export async function linkAntigravitySlotPluginBin(input: {
  slotDir: string
  dataDirectory: string
  canonicalAppDataDir: string
  useCanonical: boolean
  platform: NodeJS.Platform
}): Promise<void> {
  const { slotDir, dataDirectory, canonicalAppDataDir, useCanonical, platform } = input
  const target = useCanonical
    ? join(canonicalAppDataDir, ANTIGRAVITY_PLUGIN_BIN_DIR)
    : join(dataDirectory, ORCA_FALLBACK_PLUGIN_BIN_DIR)
  if (!(await statSafe(fs.lstat(target)))) {
    // Non-recursive for canonical so a vanished canonical dir is never recreated behind MCP sharing.
    await fs.mkdir(target, { recursive: !useCanonical, mode: 0o700 }).catch((e: unknown) => {
      if (!hasErrorCode(e, 'EEXIST') && !isDefinitiveAbsence(e)) {
        throw e
      }
    })
  }
  const link = join(slotDir, ANTIGRAVITY_PLUGIN_BIN_DIR)
  const [targetStat, slotStat] = await Promise.all([
    statSafe(fs.stat(target)),
    statSafe(fs.lstat(link))
  ])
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
      backup = join(
        slotDir,
        `${SWAP_BACKUP_PREFIX}${process.pid}-${randomUUID()}${SWAP_BACKUP_SUFFIX}`
      )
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
