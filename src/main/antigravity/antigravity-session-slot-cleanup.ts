import { ownsMcp } from './antigravity-default-store'
// Strip secrets/rebuildables at rest and delete Antigravity session slots (secrets first).

import { openDirectory } from '../../shared/open-directory'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import * as profiles from './profiles/antigravity-profile-paths'
import { antigravitySessionSlotsRoot } from './agy-stranded-login'
import { removeAgyLoginFromAppDataDir } from './agy-login-copy'
import {
  ANTIGRAVITY_PLUGIN_BIN_DIR,
  isAntigravityPluginBinBackup,
  isCanonicalPluginBinAliasedInSlot
} from './antigravity-plugin-bin'
import {
  antigravitySessionSlotDir,
  resolveAntigravitySessionSlot,
  withAntigravitySlotTurn
} from './antigravity-session-store'
import { isAgyLoginArtifactFileName } from './native-credential-slot'

const MCP_TOKENS_FILE = 'mcp_oauth_tokens.json'

const hasCode = (e: unknown, ...c: readonly string[]) =>
  typeof e === 'object' && e !== null && 'code' in e && c.includes(String(e.code))

const lstatSafe = (path: string) =>
  fs.lstat(path).catch((e: unknown) => (hasCode(e, 'ENOENT', 'ENOTDIR') ? null : Promise.reject(e)))

const isLinkedMcp = (st: Awaited<ReturnType<typeof lstatSafe>>) =>
  Boolean(st && (st.isSymbolicLink() || st.nlink > 1))

function antigravitySlotDirsForSession(
  dataDir: string,
  sessionId: string,
  options?: { userHome?: string; platform?: NodeJS.Platform }
): string[] {
  const primary = antigravitySessionSlotDir(dataDir, sessionId)
  const userHome = options?.userHome ?? homedir()
  if ((options?.platform ?? process.platform) === 'win32' && userHome) {
    const fb = resolveAntigravitySessionSlot(dataDir, sessionId, join(userHome, '.gemini')).slotDir
    if (resolve(fb) !== resolve(primary)) {
      return [primary, fb]
    }
  }
  return [primary]
}

/** Removes secrets and rebuildable binaries from an at-rest slot, keeping conversations and brain.
 *  Returns true only when at least one file or folder was removed. */
export function stripAntigravitySessionSlotDir(
  slotDir: string,
  userHome = homedir(),
  dataDir?: string
): Promise<boolean> {
  return withAntigravitySlotTurn(slotDir, async () => {
    const rootStat = await lstatSafe(slotDir)
    // Never follow a symlink or junction at slotDir.
    if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return false
    }
    const names = await fs
      .readdir(slotDir)
      .catch((e: unknown) => (hasCode(e, 'ENOENT', 'ENOTDIR') ? null : Promise.reject(e)))
    if (!names) {
      return false
    }
    const hasLoginToken = names.some(isAgyLoginArtifactFileName)
    // Keep standalone slot-local files unless Orca staged the copy.
    const mcpPath = join(slotDir, MCP_TOKENS_FILE)
    const mcpStat = names.includes(MCP_TOKENS_FILE) ? await lstatSafe(mcpPath) : null
    const copied = names.includes('.orca-mcp-copy') && (await ownsMcp(slotDir))
    const stripMcp = copied || isLinkedMcp(mcpStat)
    const hasBin = names.includes('bin')
    const pluginBinPath = join(slotDir, ANTIGRAVITY_PLUGIN_BIN_DIR)
    const pluginBinStat = names.includes(ANTIGRAVITY_PLUGIN_BIN_DIR)
      ? await lstatSafe(pluginBinPath)
      : null
    // Strip slot-local plugin_bin copies from older builds or link fallbacks, keeping shared links
    // and any real directory that canonical plugin_bin aliases into.
    const stripPluginBin = Boolean(
      pluginBinStat &&
      !pluginBinStat.isSymbolicLink() &&
      !(await isCanonicalPluginBinAliasedInSlot(pluginBinPath, userHome, dataDir))
    )
    const pluginBinBackups: string[] = []
    for (const name of names) {
      if (!isAntigravityPluginBinBackup(name)) {
        continue
      }
      const backupPath = join(slotDir, name)
      const st = await lstatSafe(backupPath)
      if (st && !st.isSymbolicLink()) {
        pluginBinBackups.push(backupPath)
      }
    }
    if (
      !hasLoginToken &&
      !stripMcp &&
      !hasBin &&
      !stripPluginBin &&
      pluginBinBackups.length === 0
    ) {
      return false
    }
    // Secrets go first so a locked bin/ on Windows still leaves no credentials behind.
    if (hasLoginToken) {
      await removeAgyLoginFromAppDataDir(slotDir, userHome)
    }
    if (stripMcp) {
      await fs.rm(mcpPath, { force: true, maxRetries: 3 })
      if (copied) {
        await fs.rm(join(slotDir, '.orca-mcp-copy'), { force: true })
      }
    }
    if (hasBin) {
      await fs.rm(join(slotDir, 'bin'), { recursive: true, force: true, maxRetries: 3 })
    }
    if (stripPluginBin) {
      await fs.rm(pluginBinPath, { recursive: true, force: true, maxRetries: 3 })
    }
    for (const backupPath of pluginBinBackups) {
      await fs.rm(backupPath, { recursive: true, force: true, maxRetries: 3 })
    }
    return true
  })
}

export async function stripAntigravitySessionSlot(
  dataDir: string,
  sessionId: string,
  options?: { userHome?: string; platform?: NodeJS.Platform }
): Promise<boolean> {
  let stripped = false
  for (const dir of antigravitySlotDirsForSession(dataDir, sessionId, options)) {
    if (await stripAntigravitySessionSlotDir(dir, options?.userHome, dataDir)) {
      stripped = true
    }
  }
  return stripped
}

/** Removes secrets first, then deletes the slot directory itself without following a symlinked root. */
export function deleteAntigravitySessionSlotDir(
  slotDir: string,
  userHome = homedir()
): Promise<void> {
  return withAntigravitySlotTurn(slotDir, async () => {
    const rootStat = await lstatSafe(slotDir)
    if (!rootStat) {
      return
    }
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      await fs.rm(slotDir, { force: true, maxRetries: 3 })
      return
    }
    await removeAgyLoginFromAppDataDir(slotDir, userHome).catch(() => undefined)
    await fs
      .rm(join(slotDir, MCP_TOKENS_FILE), { force: true, maxRetries: 3 })
      .catch(() => undefined)
    await fs.rm(slotDir, { recursive: true, force: true, maxRetries: 3 })
  })
}

export async function deleteAntigravitySessionSlot(
  dataDir: string,
  sessionId: string,
  options?: { userHome?: string; platform?: NodeJS.Platform }
): Promise<void> {
  for (const dir of antigravitySlotDirsForSession(dataDir, sessionId, options)) {
    await deleteAntigravitySessionSlotDir(dir, options?.userHome).catch(() => undefined)
  }
}

export async function* profileSlotRoots(data: string, errors: unknown[], stop?: () => boolean) {
  const root = profiles.antigravityProfilesRoot(data)
  if (!(await lstatSafe(root))?.isDirectory()) {
    return
  }
  const entries = await openDirectory(root).catch((e) =>
    hasCode(e, 'ENOENT') ? [] : Promise.reject(e)
  )
  for await (const entry of entries) {
    if (stop?.()) {
      return
    }
    if (entry.isDirectory() && profiles.isValidAntigravityAccountId(entry.name)) {
      const slots = antigravitySessionSlotsRoot(join(root, entry.name))
      const stat = await lstatSafe(slots).catch((error) => void errors.push(error))
      if (stat && stat.isDirectory()) {
        yield slots
      }
    }
  }
}
export async function cleanProfileSlot(slot: string, forget: boolean) {
  return withAntigravitySlotTurn(slot, async () => {
    if (!(await lstatSafe(slot))?.isDirectory()) {
      return false
    }
    const root = dirname(slot)
    for (const path of [dirname(dirname(root)), dirname(root), root, slot]) {
      await profiles.profileDirectoryIdentity(path)
    }
    const errors: unknown[] = []
    const failed = (error: unknown) => errors.push(error)
    const names: string[] = await fs.readdir(slot).catch((e) => (failed(e), []))
    const mcpStat =
      !forget && names.includes(MCP_TOKENS_FILE)
        ? await lstatSafe(join(slot, MCP_TOKENS_FILE)).catch((e) => (failed(e), null))
        : null
    const stripMcp = forget || isLinkedMcp(mcpStat)
    const files = names.filter(
      (name) => isAgyLoginArtifactFileName(name) || (stripMcp && name === MCP_TOKENS_FILE)
    )
    const options = { force: true, maxRetries: 3 }
    for (const name of files) {
      await fs.rm(join(slot, name), options).catch(failed)
    }
    if (forget) {
      await fs.rm(slot, { ...options, recursive: true }).catch(failed)
    }
    if (errors.length) {
      throw new AggregateError(errors, 'Antigravity slot cleanup failed')
    }
    return forget || files.length > 0
  })
}
