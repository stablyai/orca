// GJC's ACP server takes no system prompt; it reads the folder's `.gjc/rules` once, as a session
// opens. So Orca's rule is a file of its own there only while one opens, and the user's
// `.gjc/AGENTS.md` is never touched.

import { createHash, randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile
} from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { lock } from '#shared/filesystem/file-lock'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { AcpInstructionsLeftoverError } from '../acp/launch/acp-instructions-leftover-error'
import { readManagedHookProcessIdentity } from '../agent-hooks/installation/locking/managed-hook-owner-identity'

// GJC skips rules the repository ignores and keeps one rule per name, so a second extension
// survives an ignored `*.md` or `*.mdc` without giving the text twice.
const EXTENSIONS = ['mdc', 'md'] as const
// <bytes hash>-<host>-<pid>-<folders made>-<launch>: what proves a leftover Orca's, and abandoned.
const OWN_RULE_NAME =
  /^orca-standing-instructions-([0-9a-f]{32})-([0-9a-f]{8})-(\d+)-([0-2])-([0-9a-f]{16}|unknown)-([0-9a-f-]{36})\.mdc?(?:\.staging)?$/
const LEGACY_RULE_NAME =
  /^orca-standing-instructions-([0-9a-f]{32})-([0-9a-f]{8})-(\d+)-([0-2])-([0-9a-f-]{36})\.mdc?(?:\.staging)?$/
const LEFTOVER_REMOVE_ATTEMPTS = 3
const LEFTOVER_REMOVE_RETRY_MS = 20

/** One same-user lock root for every GJC open; failure to use it refuses the open. */
async function openLockRoot(): Promise<string> {
  const primary = join(homedir(), '.orca', 'locks', 'gjc-open')
  await mkdir(primary, { recursive: true, mode: 0o700 })
  return primary
}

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

const UNKNOWN_PROCESS_IDENTITY = 'unknown'
let selfProcessIdentity: Promise<string> | undefined

async function processIdentityToken(pid: number): Promise<string> {
  const identity = await readManagedHookProcessIdentity(pid)
  return identity ? digest(identity, 16) : UNKNOWN_PROCESS_IDENTITY
}

function currentProcessIdentityToken(): Promise<string> {
  selfProcessIdentity ??= processIdentityToken(process.pid)
  return selfProcessIdentity
}

/** A reused PID is a different process; an inconclusive probe stays live (fail closed). */
async function ruleOwnerRuns(pid: number, token: string | undefined): Promise<boolean> {
  if (!processRuns(pid)) {
    return false
  }
  if (token === undefined || token === UNKNOWN_PROCESS_IDENTITY) {
    return true
  }
  const live = await readManagedHookProcessIdentity(pid)
  if (live === null) {
    return false
  }
  if (live === undefined) {
    return true
  }
  return digest(live, 16) === token
}

/** Removes `file` only while it is a plain file holding exactly the bytes Orca wrote. */
async function removeIfUnchanged(file: string, hash: string): Promise<void> {
  await retryLeftoverAccess(async () => {
    const info = await lstat(file)
    if (info.isFile() && digest(await readFile(file), 32) === hash) {
      await rm(file, { force: true })
    }
  }).catch((error: unknown) => {
    throw new AcpInstructionsLeftoverError(`Orca could not restore the temporary rule ${file}`, {
      cause: error
    })
  })
}

/** Removes the folders an open made, innermost first; one that gained other files stays. */
async function removeMadeFolders(rulesDir: string, made: number): Promise<void> {
  for (const dir of [rulesDir, dirname(rulesDir)].slice(0, made)) {
    await rmdir(dir).catch(() => undefined)
  }
}

async function retryLeftoverAccess<T>(run: () => Promise<T>): Promise<T | undefined> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return undefined
      }
      if (attempt === LEFTOVER_REMOVE_ATTEMPTS) {
        throw error
      }
      const retry = Promise.withResolvers<void>()
      setTimeout(retry.resolve, LEFTOVER_REMOVE_RETRY_MS)
      await retry.promise
    }
  }
}

async function sweepLeftoverRules(rulesDir: string): Promise<void> {
  const host = digest(hostname(), 8)
  let made = 0
  const names = await retryLeftoverAccess(() => readdir(rulesDir)).catch((error: unknown) => {
    throw new AcpInstructionsLeftoverError(
      `Orca's temporary rules could not be inspected in ${rulesDir}, so Gajae Code did not open another chat`,
      { cause: error }
    )
  })
  for (const name of names ?? []) {
    const current = OWN_RULE_NAME.exec(name)
    const legacy = current ? null : LEGACY_RULE_NAME.exec(name)
    const [, hash, ruleHost, pid, folders, tokenOrLaunch, launchOrUndefined] =
      current ?? legacy ?? []
    const launch = current ? launchOrUndefined : tokenOrLaunch
    const token = current ? tokenOrLaunch : undefined
    if (!hash || !launch) {
      continue
    }
    const file = join(rulesDir, name)
    const running =
      Number(pid) === process.pid ? placed.has(launch) : await ruleOwnerRuns(Number(pid), token)
    const abandoned = ruleHost === host && !running
    const removed = await retryLeftoverAccess(async () => {
      const info = await lstat(file)
      if (!info.isFile() || digest(await readFile(file), 32) !== hash) {
        return false
      }
      // A different host or live process may still be opening; age isn't evidence of exit.
      if (!abandoned) {
        return 'live' as const
      }
      await rm(file, { force: true })
      return true
    }).catch((error: unknown) => {
      throw new AcpInstructionsLeftoverError(
        `Orca's temporary rule ${file} could not be removed, so Gajae Code did not open another chat on it`,
        { cause: error }
      )
    })
    if (removed === 'live') {
      throw new AcpInstructionsLeftoverError(
        `Orca's temporary rule ${file} is still in use, so Gajae Code did not open another chat on it`
      )
    }
    if (removed === true) {
      made = Math.max(made, Number(folders))
    }
  }
  await removeMadeFolders(rulesDir, made)
}

/** The real rules folder, so folders that link one `.gjc` wait for each other. */
async function rulesFolder(cwd: string): Promise<string> {
  const folder = await realpath(cwd)
  const canonicalOrAbsent = (path: string) =>
    realpath(path).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return path
      }
      throw new AcpInstructionsLeftoverError(
        `Orca could not resolve its temporary rules in ${path}`,
        {
          cause: error
        }
      )
    })
  const gjc = await canonicalOrAbsent(join(folder, '.gjc'))
  return canonicalOrAbsent(join(gjc, 'rules'))
}

async function writeRule(rulesDir: string, text: string): Promise<() => Promise<void>> {
  const bytes = `---\ndescription: Orca's standing instructions for this chat\nalwaysApply: true\n---\n${text}\n`
  const hash = digest(bytes, 32)
  const launch = randomUUID()
  const made = (await exists(rulesDir)) ? 0 : (await exists(dirname(rulesDir))) ? 1 : 2
  const identity = await currentProcessIdentityToken()
  const stem = `orca-standing-instructions-${hash}-${digest(hostname(), 8)}-${process.pid}-${made}-${identity}-${launch}`
  const files = EXTENSIONS.map((extension) => join(rulesDir, `${stem}.${extension}`))
  const staged = files.map((file) => ({ file, staging: `${file}.staging` }))
  const undo = async (): Promise<void> => {
    try {
      // A user who edited the rule while the session opened keeps their edit.
      const results = await Promise.allSettled(files.map((file) => removeIfUnchanged(file, hash)))
      await removeMadeFolders(rulesDir, made)
      const failure = results.find((result) => result.status === 'rejected')
      if (failure) {
        throw failure.reason
      }
    } finally {
      placed.delete(launch)
    }
  }
  placed.add(launch)
  try {
    await mkdir(rulesDir, { recursive: true })
    // Stage under names GJC does not load, then rename into place atomically.
    for (const { staging } of staged) {
      await writeFile(staging, bytes, { flag: 'wx', mode: 0o600 })
    }
    for (const { file, staging } of staged) {
      await rename(staging, file)
    }
    return undo
  } catch (error) {
    // The names are this launch's alone, so a half-written file is Orca's too.
    await Promise.all(
      staged
        .flatMap(({ file, staging }) => [file, staging])
        .map((file) => rm(file, { force: true }).catch(() => undefined))
    )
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
  const release = await openLockRoot()
    .then((lockRoot) =>
      lock(join(lockRoot, digest(key, 64)), {
        retries: {
          retries: 160,
          minTimeout: 20,
          maxTimeout: 250,
          factor: 1.2,
          maxRetryTime: 30_000
        },
        stale: 120_000
      })
    )
    .catch((error: unknown) => {
      throw new AcpInstructionsLeftoverError(
        `Orca could not reserve its temporary rules in ${rulesDir}`,
        {
          cause: error
        }
      )
    })
  try {
    await sweepLeftoverRules(rulesDir)
    const undo = text ? await writeRule(rulesDir, text) : undefined
    return async () => {
      try {
        await undo?.()
      } finally {
        await release()
      }
    }
  } catch (error) {
    await release().catch(() => undefined)
    throw error
  }
}
