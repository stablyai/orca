// GJC's ACP server takes no system prompt; it reads the folder's `.gjc/rules` once, as a session
// opens. So Orca's rule is a file of its own there only while one opens, and the user's
// `.gjc/AGENTS.md` is never touched.

import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { AcpInstructionsLeftoverError } from '../acp/launch/acp-instructions-leftover-error'

// GJC skips rules the repository ignores and keeps one rule per name, so a second extension
// survives an ignored `*.md` or `*.mdc` without giving the text twice.
const EXTENSIONS = ['mdc', 'md'] as const
// <bytes hash>-<host>-<pid>-<folders made>-<launch>: what proves a leftover Orca's, and abandoned.
const OWN_RULE_NAME =
  /^orca-standing-instructions-([0-9a-f]{32})-([0-9a-f]{8})-(\d+)-([0-2])-([0-9a-f-]{36})\.mdc?$/
// Bounds a leftover whose process can't be checked: another host's, or a reused pid.
const LEFTOVER_AGE_MS = 10 * 60_000
const LEFTOVER_REMOVE_ATTEMPTS = 3
const LEFTOVER_REMOVE_RETRY_MS = 20

const opening = new Map<string, { lock: PrioritySemaphore; users: number }>()
const placed = new Set<string>()

const digest = (bytes: Buffer | string, length: number): string =>
  createHash('sha256').update(bytes).digest('hex').slice(0, length)

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    (error: unknown) => !isDefinitiveAbsence(error)
  )
}

function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}

/** Removes `file` only while it is a plain file holding exactly the bytes Orca wrote. */
async function removeIfUnchanged(file: string, hash: string): Promise<void> {
  const info = await lstat(file).catch(() => undefined)
  if (info?.isFile() && digest(await readFile(file), 32) === hash) {
    await rm(file, { force: true })
  }
}

/** Removes the folders an open made, innermost first; one that gained other files stays. */
async function removeMadeFolders(rulesDir: string, made: number): Promise<void> {
  for (const dir of [rulesDir, dirname(rulesDir)].slice(0, made)) {
    await rmdir(dir).catch(() => undefined)
  }
}

async function removeLeftoverRule(
  file: string,
  hash: string
): Promise<'removed' | 'changed' | 'stuck'> {
  for (let attempt = 0; attempt < LEFTOVER_REMOVE_ATTEMPTS; attempt++) {
    let info
    try {
      info = await lstat(file)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return 'removed'
      }
      return 'changed'
    }
    if (!info.isFile()) {
      return 'removed'
    }
    let bytes: Buffer
    try {
      bytes = await readFile(file)
    } catch (error) {
      return isDefinitiveAbsence(error) ? 'removed' : 'changed'
    }
    // A user who edited the rule keeps their edit; never block opens on it.
    if (digest(bytes, 32) !== hash) {
      return 'changed'
    }
    try {
      await rm(file, { force: true })
      return 'removed'
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return 'removed'
      }
    }
    if (attempt + 1 < LEFTOVER_REMOVE_ATTEMPTS) {
      const retry = Promise.withResolvers<void>()
      setTimeout(retry.resolve, LEFTOVER_REMOVE_RETRY_MS)
      await retry.promise
    }
  }
  return 'stuck'
}

async function sweepLeftoverRules(rulesDir: string): Promise<void> {
  const host = digest(hostname(), 8)
  let made = 0
  let stuck: string | undefined
  for (const name of await readdir(rulesDir).catch(() => [])) {
    const [, hash, ruleHost, pid, folders, launch] = OWN_RULE_NAME.exec(name) ?? []
    if (!hash || !launch) {
      continue
    }
    const file = join(rulesDir, name)
    const info = await lstat(file).catch(() => undefined)
    const running = Number(pid) === process.pid ? placed.has(launch) : processRuns(Number(pid))
    const abandoned = ruleHost === host && !running
    if (info && (abandoned || Date.now() - info.mtimeMs > LEFTOVER_AGE_MS)) {
      if ((await removeLeftoverRule(file, hash)) === 'stuck') {
        stuck ??= file
      }
      made = Math.max(made, Number(folders))
    }
  }
  await removeMadeFolders(rulesDir, made)
  if (stuck !== undefined) {
    throw new AcpInstructionsLeftoverError(
      `Orca's temporary rule ${stuck} could not be removed, so Gajae Code did not open another chat on it`
    )
  }
}

/** The real rules folder, so folders that link one `.gjc` wait for each other. */
async function rulesFolder(cwd: string): Promise<string> {
  const folder = await realpath(cwd)
  const gjc = await realpath(join(folder, '.gjc')).catch(() => join(folder, '.gjc'))
  return realpath(join(gjc, 'rules')).catch(() => join(gjc, 'rules'))
}

async function writeRule(rulesDir: string, text: string): Promise<() => Promise<void>> {
  const bytes = `---\ndescription: Orca's standing instructions for this chat\nalwaysApply: true\n---\n${text}\n`
  const hash = digest(bytes, 32)
  const launch = randomUUID()
  const made = (await exists(rulesDir)) ? 0 : (await exists(dirname(rulesDir))) ? 1 : 2
  const stem = `orca-standing-instructions-${hash}-${digest(hostname(), 8)}-${process.pid}-${made}-${launch}`
  const files = EXTENSIONS.map((extension) => join(rulesDir, `${stem}.${extension}`))
  const undo = async (): Promise<void> => {
    try {
      // A user who edited the rule while the session opened keeps their edit.
      await Promise.all(files.map((file) => removeIfUnchanged(file, hash)))
      await removeMadeFolders(rulesDir, made)
    } finally {
      placed.delete(launch)
    }
  }
  placed.add(launch)
  try {
    await mkdir(rulesDir, { recursive: true })
    for (const file of files) {
      await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
    }
    return undo
  } catch (error) {
    // The names are this launch's alone, so a half-written file is Orca's too.
    await Promise.all(files.map((file) => rm(file, { force: true }).catch(() => undefined)))
    await undo().catch(() => undefined)
    throw error
  }
}

/** Places `text` as an always-applied rule for one session open and returns what removes it.
 *  Without text it still waits its turn, so a chat never opens on another chat's rule. */
export async function placeGajaeCodeOpeningRule(
  cwd: string,
  text: string
): Promise<() => Promise<void>> {
  const rulesDir = await rulesFolder(cwd)
  const key = process.platform === 'win32' ? rulesDir.toLowerCase() : rulesDir
  const turn = opening.get(key) ?? { lock: new PrioritySemaphore(1), users: 0 }
  opening.set(key, turn)
  turn.users++
  const release = await turn.lock.acquire(() => 0)
  const unlock = (): void => {
    release()
    if (--turn.users === 0) {
      opening.delete(key)
    }
  }
  try {
    await sweepLeftoverRules(rulesDir)
    const undo = text ? await writeRule(rulesDir, text) : undefined
    return async () => {
      try {
        await undo?.()
      } finally {
        unlock()
      }
    }
  } catch (error) {
    unlock()
    throw error
  }
}
