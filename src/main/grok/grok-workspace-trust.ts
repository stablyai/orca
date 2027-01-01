import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { resolveGrokHomeDir } from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import { lock } from '#shared/filesystem/file-lock'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  enclosingCheckoutRoot,
  resolveClaudeGitTrustRoot
} from '../claude/configuration/claude-git-trust-root'
import { ensureDirectory } from '../filesystem/ensure-directory'

/** Grok's workspace_key: the main checkout for a linked worktree, else the checkout root, else the folder. Null if too broad. */
export async function resolveGrokTrustKey(
  workspacePath: string,
  isTooBroad: (path: string) => Promise<boolean>
): Promise<string | null> {
  const folder = await realpath(workspacePath)
  const checkout = await enclosingCheckoutRoot(folder)
  const mainCheckout = checkout && (await resolveClaudeGitTrustRoot(folder))
  // A bare repo's worktree resolves to the bare directory, but Grok keys it on the worktree.
  const isMainCheckout =
    mainCheckout !== null && (await enclosingCheckoutRoot(mainCheckout)) === mainCheckout
  const root = isMainCheckout ? mainCheckout : checkout
  // Grok falls back to the launch folder when a home folder is itself a repository.
  if (root && !(await isTooBroad(root))) {
    return root
  }
  return (await isTooBroad(folder)) ? null : folder
}

function readFolders(text: string): Record<string, unknown> | null {
  try {
    const { folders = {} } = parseToml(text, { integersAsBigInt: 'asNeeded' })
    return isPlainRecord(folders) ? folders : null
  } catch {
    return null
  }
}

/** Record the grant Grok saves when the user accepts its folder prompt; any saved decision wins. */
export async function markGrokFolderTrusted(
  trustKey: string,
  env: Record<string, string | undefined>,
  home: string
): Promise<void> {
  const trustFile = join(resolveGrokHomeDir(env, home), 'trusted_folders.toml')
  await ensureDirectory(dirname(trustFile), { mode: 0o700 })
  // Only Orca's own processes take this lock; `<file>.lock` is Grok's, and a different kind.
  const release = await lock(trustFile, {
    lockfilePath: `${trustFile}.orca-lock`,
    realpath: false,
    // Losing the lock mid-write can break the file; a lock left by a crash only means Grok asks.
    stale: 60_000,
    retries: { retries: 50, factor: 1, minTimeout: 20, maxTimeout: 40, randomize: true }
  })
  try {
    await appendTrustedFolder(trustFile, trustKey)
  } finally {
    await release().catch(() => {})
  }
}

/** Grok replaces the file by rename, so adding to the file that was read never undoes its save. */
async function appendTrustedFolder(trustFile: string, trustKey: string): Promise<void> {
  const file = await open(trustFile, constants.O_RDWR | constants.O_CREAT, 0o600)
  try {
    const text = await file.readFile('utf8')
    const folders = readFolders(text)
    if (!folders || Object.hasOwn(folders, trustKey)) {
      return
    }
    const separator = text.trim() ? (text.endsWith('\n') ? '\n' : '\n\n') : ''
    const entry = `${separator}[folders.${JSON.stringify(trustKey)}]\ntrusted = true\ndecided_at = ${Math.floor(Date.now() / 1000)}\n`
    // An inline `folders = {…}` table cannot take an appended section.
    if (!readFolders(text + entry)) {
      return
    }
    const { size } = await file.stat()
    // Another writer got in after a stalled lock expired; writing now would land on its entry.
    if (size !== Buffer.byteLength(text)) {
      return
    }
    try {
      await file.writeFile(entry)
    } catch (error) {
      // Half an entry would make Grok reject the whole file.
      await file.truncate(size)
      throw error
    }
  } finally {
    await file.close()
  }
}
