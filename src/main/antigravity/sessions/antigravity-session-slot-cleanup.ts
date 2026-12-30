// Strip secrets/rebuildables at rest and delete Antigravity session slots (secrets first).

import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeAgyLoginFromAppDataDir } from '../login/agy-login-copy'
import {
  ANTIGRAVITY_BIN_DIRS,
  isAntigravityPluginBinBackup,
  isCanonicalPluginBinAliasedInSlot
} from './antigravity-plugin-bin'
import {
  antigravitySessionSlotDir,
  resolveAntigravitySessionSlot,
  withAntigravitySlotTurn
} from './antigravity-session-store'
import { AGY_NO_LOGIN_MARKER } from '../login/agy-stranded-login'
import {
  ANTIGRAVITY_LEGACY_TOKEN_FILE,
  isAgyLoginArtifactFileName
} from '../credentials/native-credential-slot'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

const MCP_TOKENS_FILE = 'mcp_oauth_tokens.json'

const lstatSafe = (path: string) =>
  fs.lstat(path).catch((e: unknown) => (isDefinitiveAbsence(e) ? null : Promise.reject(e)))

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
      .catch((e: unknown) => (isDefinitiveAbsence(e) ? null : Promise.reject(e)))
    if (!names) {
      return false
    }
    // Secrets go first so a locked or unreadable bin/ still leaves no credentials behind.
    const strippedLogin =
      names.some(isAgyLoginArtifactFileName) &&
      (await removeAgyLoginFromAppDataDir(slotDir, userHome))
    // Only strip mcp_oauth_tokens.json when linked to canonical; preserve standalone slot-local copies.
    const mcpPath = join(slotDir, MCP_TOKENS_FILE)
    const mcpStat = names.includes(MCP_TOKENS_FILE) ? await lstatSafe(mcpPath) : null
    const stripMcp = Boolean(mcpStat && (mcpStat.isSymbolicLink() || mcpStat.nlink > 1))
    if (stripMcp) {
      await fs.rm(mcpPath, { force: true, maxRetries: 3 })
    }
    // Strip slot-local copies from older builds or link fallbacks, keeping shared links and any
    // real directory that the shared folder aliases into.
    const rebuildable: string[] = []
    for (const name of ANTIGRAVITY_BIN_DIRS) {
      const st = names.includes(name) ? await lstatSafe(join(slotDir, name)) : null
      if (
        st &&
        !st.isSymbolicLink() &&
        !(await isCanonicalPluginBinAliasedInSlot(slotDir, name, userHome, dataDir))
      ) {
        rebuildable.push(join(slotDir, name))
      }
    }
    for (const name of names) {
      if (!isAntigravityPluginBinBackup(name)) {
        continue
      }
      const backupPath = join(slotDir, name)
      const st = await lstatSafe(backupPath)
      if (st && !st.isSymbolicLink()) {
        rebuildable.push(backupPath)
      }
    }
    for (const path of rebuildable) {
      await fs.rm(path, { recursive: true, force: true, maxRetries: 3 })
    }
    return strippedLogin || stripMcp || rebuildable.length > 0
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
): Promise<boolean> {
  return withAntigravitySlotTurn(slotDir, async () => {
    const rootStat = await lstatSafe(slotDir)
    if (!rootStat) {
      return false
    }
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      await fs.rm(slotDir, { force: true, maxRetries: 3 })
      return true
    }
    // A failed unlink gets another chance in the recursive removal. Only recovery must wait.
    const removed = await removeAgyLoginFromAppDataDir(slotDir, userHome).catch(() => undefined)
    if (removed === false) {
      // Delete the chat now. The unowned-slot sweep retries the login and its marker.
      for (const name of await fs.readdir(slotDir)) {
        if (name !== ANTIGRAVITY_LEGACY_TOKEN_FILE && name !== AGY_NO_LOGIN_MARKER) {
          await fs.rm(join(slotDir, name), { recursive: true, force: true, maxRetries: 3 })
        }
      }
      return false
    }
    await fs
      .rm(join(slotDir, MCP_TOKENS_FILE), { force: true, maxRetries: 3 })
      .catch(() => undefined)
    await fs.rm(slotDir, { recursive: true, force: true, maxRetries: 3 })
    return true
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
