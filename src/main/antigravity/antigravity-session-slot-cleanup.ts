// Strip secrets/rebuildables at rest and delete Antigravity session slots (secrets first).

import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeAgyLoginFromAppDataDir } from './agy-login-copy'
import {
  antigravitySessionSlotDir,
  resolveAntigravitySessionSlot,
  withAntigravitySlotTurn
} from './antigravity-session-store'

const MCP_TOKENS_FILE = 'mcp_oauth_tokens.json'
const AGY_LOGIN_TOKEN_PREFIX = 'antigravity-oauth-token'

const hasCode = (e: unknown, ...c: readonly string[]) =>
  typeof e === 'object' && e !== null && 'code' in e && c.includes(String(e.code))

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

/** Removes secrets and rebuildable binaries from an at-rest slot, keeping conversations and brain. */
export function stripAntigravitySessionSlotDir(slotDir: string): Promise<void> {
  return withAntigravitySlotTurn(slotDir, async () => {
    const names = await fs
      .readdir(slotDir)
      .catch((e: unknown) => (hasCode(e, 'ENOENT', 'ENOTDIR') ? null : Promise.reject(e)))
    if (!names) {
      return
    }
    const hasSecret = names.some(
      (n) =>
        n === MCP_TOKENS_FILE ||
        n === AGY_LOGIN_TOKEN_PREFIX ||
        n.startsWith(`${AGY_LOGIN_TOKEN_PREFIX}.`)
    )
    const hasBin = names.includes('bin')
    if (!hasSecret && !hasBin) {
      return
    }
    // Secrets go first so a locked bin/ on Windows still leaves no credentials behind.
    if (hasSecret) {
      await removeAgyLoginFromAppDataDir(slotDir)
      await fs.rm(join(slotDir, MCP_TOKENS_FILE), { force: true, maxRetries: 3 })
    }
    if (hasBin) {
      await fs.rm(join(slotDir, 'bin'), { recursive: true, force: true, maxRetries: 3 })
    }
  })
}

export async function stripAntigravitySessionSlot(
  dataDir: string,
  sessionId: string,
  options?: { userHome?: string; platform?: NodeJS.Platform }
): Promise<void> {
  for (const dir of antigravitySlotDirsForSession(dataDir, sessionId, options)) {
    await stripAntigravitySessionSlotDir(dir)
  }
}

/** Removes secrets first, then deletes the slot directory itself. */
export function deleteAntigravitySessionSlotDir(slotDir: string): Promise<void> {
  return withAntigravitySlotTurn(slotDir, async () => {
    await removeAgyLoginFromAppDataDir(slotDir).catch(() => undefined)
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
    await deleteAntigravitySessionSlotDir(dir).catch(() => undefined)
  }
}
