import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { orcaUserDir } from '../credentials/orca-user-directory'

const ownerToken = randomUUID()
const OWNER_FILE_PATTERN = /^owner-([\da-f-]{36})\.json$/i

type GrokHookOwner = { token: string; pid: number }

const ownerRecord = `${JSON.stringify({ token: ownerToken, pid: process.pid } satisfies GrokHookOwner)}\n`
const createOwner = { flag: 'wx', mode: 0o600 }
let registered = false
let joining: Promise<void> | undefined

function ownerDirectory(): string {
  return join(orcaUserDir(), 'agent-hooks', 'grok-owners')
}

function ownerPath(directory = ownerDirectory()): string {
  return join(directory, `owner-${ownerToken}.json`)
}

export function registerGrokHookOwner(): void {
  const directory = ownerDirectory()
  mkdirSync(directory, { recursive: true })
  try {
    writeFileSync(ownerPath(directory), ownerRecord, createOwner)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error
    }
  }
  registered = true
}

// Another desktop may have opened Grok after this desktop started. Join its existing owner directory.
export function retainSharedGrokHookOwner(): void {
  if (registered || joining) {
    return
  }
  joining = writeFile(ownerPath(), ownerRecord, createOwner)
    .then(() => {
      registered = true
    })
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') {
        registered = true
      } else if (error.code !== 'ENOENT') {
        console.warn('[grok] failed to retain the shared hook:', error)
      }
    })
    .finally(() => {
      joining = undefined
    })
}

export async function unregisterGrokHookOwner(): Promise<void> {
  await joining
  registered = false
  await rm(ownerPath(), { force: true })
}

export async function releaseGrokHookOwnerAndCheckForPeers(): Promise<boolean> {
  const directory = ownerDirectory()
  await unregisterGrokHookOwner()
  return await hasLivePeer(directory, ownerToken, probeProcess)
}

/** Fast second check after liveness pruning closes the registration race before cleanup commits. */
export async function hasRegisteredGrokHookOwner(directory = ownerDirectory()): Promise<boolean> {
  try {
    return (await readdir(directory)).some((entry) => OWNER_FILE_PATTERN.test(entry))
  } catch (error) {
    // Why: unverifiable ownership must preserve the shared hook, never delete it.
    return (error as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

export async function hasLivePeer(
  directory: string,
  currentToken: string,
  probe: (pid: number) => Promise<boolean | undefined>
): Promise<boolean> {
  let entries: string[]
  try {
    entries = await readdir(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    // Why: unverifiable ownership must preserve the shared hook, never delete it.
    return true
  }

  for (const entry of entries) {
    const token = OWNER_FILE_PATTERN.exec(entry)?.[1]
    if (!token || token === currentToken) {
      continue
    }
    const path = join(directory, entry)
    let owner: GrokHookOwner | null = null
    try {
      const candidate = JSON.parse(await readFile(path, 'utf8')) as Partial<GrokHookOwner>
      if (
        candidate.token === token &&
        Number.isSafeInteger(candidate.pid) &&
        (candidate.pid ?? 0) > 0
      ) {
        owner = candidate as GrokHookOwner
      }
    } catch {
      // Invalid Orca-owned records cannot prove a live peer and are pruned below.
    }
    if (!owner) {
      await rm(path, { force: true })
      continue
    }
    const live = await probe(owner.pid)
    if (live === false) {
      await rm(path, { force: true })
      continue
    }
    // true proves liveness; undefined means the platform could not prove death.
    return true
  }
  return false
}

async function probeProcess(pid: number): Promise<boolean | undefined> {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH' ? false : undefined
  }
}
