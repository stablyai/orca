// The folders every per-chat Antigravity session slot shares with agy's own app data folder.

import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { ANTIGRAVITY_ACP_HOME } from '#shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { ANTIGRAVITY_AGY_CHAT_HOME_FOLDER } from '../orca-home/antigravity-agy-orca-home'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from '../chat/antigravity-chat-home'
import { linkAntigravityFolder } from '../chat/antigravity-chat-user-skills'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { hasErrorCode } from '#shared/errors/errno-code'

type RebuildableFolder = {
  name: string
  /** Shared folder in Orca's data when agy's own app data folder is absent. */
  fallback: string
  /** A slot's own files move to the shared folder before it replaces the slot's copy. */
  keepSlotFiles?: true
}

/** The one list of what slots share; every other entry in a slot is per conversation or per
 *  process. A slot's real copy of a `rebuildable` folder gives way to the shared one. */
export const ANTIGRAVITY_SHARED_FOLDERS = {
  state: ['plugin_data', 'skills'],
  rebuildable: [
    // Plugin command launchers, which agy puts on PATH. agy also writes `agentapi` here, and
    // rewrites it before each command when another agy install wrote it last.
    { name: 'bin', fallback: 'agy-bin', keepSlotFiles: true },
    // Downloaded plugin binaries.
    { name: 'plugin_bin', fallback: 'agy-plugin-bin' }
  ]
} as const satisfies { state: readonly string[]; rebuildable: readonly RebuildableFolder[] }

const SWAP_BACKUP_SUFFIX = '.old'

const statSafe = <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((e: unknown) => (isDefinitiveAbsence(e) ? null : Promise.reject(e)))

export const isAntigravitySharedFolderBackup = (name: string): boolean =>
  name.endsWith(SWAP_BACKUP_SUFFIX) &&
  ANTIGRAVITY_SHARED_FOLDERS.rebuildable.some((folder) => name.startsWith(`.${folder.name}.`))

function targetIsOutsideSlot(slotReal: string, targetReal: string, plat: NodeJS.Platform): boolean {
  const norm = (p: string) => (plat === 'win32' ? p.toLowerCase() : p)
  const rel = relative(norm(slotReal), norm(targetReal))
  return rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)
}

/** True when any shared copy of `folder` (host canonical, Orca-owned homes, or Orca fallback)
 *  resolves to or inside the slot's. Fails closed on unexpected realpath errors so cleanup
 *  still strips secrets and never deletes an unreadable alias. */
export async function isSharedFolderAliasedInSlot(
  slotDir: string,
  folder: RebuildableFolder,
  userHome: string,
  dataDir?: string,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const slotsParent = dirname(slotDir)
  const resolvedDataDir =
    dataDir ?? (basename(slotsParent) === 'agy-sessions' ? dirname(slotsParent) : undefined)
  const candidates: string[] = []
  if (userHome) {
    candidates.push(join(userHome, '.gemini', 'antigravity-cli', folder.name))
  }
  if (resolvedDataDir) {
    candidates.push(
      join(resolvedDataDir, folder.fallback),
      join(resolvedDataDir, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME, folder.name),
      join(resolvedDataDir, ANTIGRAVITY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME, folder.name)
    )
  }
  if (candidates.length === 0) {
    return false
  }
  try {
    const slotReal = await statSafe(fs.realpath(join(slotDir, folder.name)))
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

type SlotLinkInput = {
  slotDir: string
  dataDirectory: string
  canonicalAppDataDir: string
  useCanonical: boolean
  platform: NodeJS.Platform
}

/** Never fails the launch: a folder that cannot be linked leaves the slot with its own. */
export async function linkAntigravitySharedFolders(input: SlotLinkInput): Promise<void> {
  const { slotDir, canonicalAppDataDir, platform } = input
  const warn = (name: string) => (e: unknown) => {
    console.warn(`[antigravity] ${name} not linked into the session slot:`, slotDir, e)
  }
  for (const name of ANTIGRAVITY_SHARED_FOLDERS.state) {
    await linkAntigravityFolder(
      join(slotDir, name),
      join(canonicalAppDataDir, name),
      platform
    ).catch(warn(name))
  }
  for (const folder of ANTIGRAVITY_SHARED_FOLDERS.rebuildable) {
    await linkRebuildableFolder(folder, input).catch(warn(folder.name))
  }
}

/** Copies what the shared folder lacks; each entry appears whole, as other chats run from it. */
async function copyMissingEntries(from: string, to: string): Promise<void> {
  for (const name of await fs.readdir(from)) {
    if (await statSafe(fs.lstat(join(to, name)))) {
      continue
    }
    const partial = join(to, `.${name}.${randomUUID()}.tmp`)
    try {
      await fs.cp(join(from, name), partial, { recursive: true, verbatimSymlinks: true })
      await fs.rename(partial, join(to, name))
    } catch (error) {
      await fs.rm(partial, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
  }
}

/** Shares agy's own folder (or an Orca-owned fallback outside `agy-sessions` when agy's app data
 *  folder is absent) without creating a missing canonical home; swaps slot copies atomically. */
async function linkRebuildableFolder(
  folder: RebuildableFolder,
  input: SlotLinkInput
): Promise<void> {
  const { slotDir, dataDirectory, canonicalAppDataDir, useCanonical, platform } = input
  const target = useCanonical
    ? join(canonicalAppDataDir, folder.name)
    : join(dataDirectory, folder.fallback)
  if (!(await statSafe(fs.lstat(target)))) {
    // Non-recursive for canonical so a vanished canonical dir is never recreated behind MCP sharing.
    await fs.mkdir(target, { recursive: !useCanonical, mode: 0o700 }).catch((e: unknown) => {
      if (!hasErrorCode(e, 'EEXIST') && !isDefinitiveAbsence(e)) {
        throw e
      }
    })
  }
  const link = join(slotDir, folder.name)
  const [targetStat, slotStat] = await Promise.all([
    statSafe(fs.stat(target)),
    statSafe(fs.lstat(link))
  ])
  // The link still points at the fallback when agy's app data folder appeared since the last start.
  if (folder.keepSlotFiles && targetStat?.isDirectory() && slotStat?.isSymbolicLink()) {
    const [linkedReal, targetReal] = await Promise.all([
      statSafe(fs.realpath(link)),
      fs.realpath(target)
    ])
    if (linkedReal && linkedReal !== targetReal) {
      await copyMissingEntries(link, target)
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
      if (folder.keepSlotFiles) {
        await copyMissingEntries(link, target)
      }
      backup = join(slotDir, `.${folder.name}.${process.pid}-${randomUUID()}${SWAP_BACKUP_SUFFIX}`)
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
