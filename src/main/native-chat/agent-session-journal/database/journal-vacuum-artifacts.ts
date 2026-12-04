import { constants, type BigIntStats } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { isProcessDead } from './journal-domain-vacuum-files'
import { readPendingSwapManifest } from './journal-domain-vacuum-manifest'
import {
  JOURNAL_PENDING_COMPACT_FILE,
  journalDomainPendingManifestPath,
  type JournalPendingVacuumSwapManifest
} from './journal-domain-vacuum-paths'

const RUN_DIRECTORY = /^run-([1-9][0-9]*)-[A-Za-z0-9]{6}$/
const REAP_DIRECTORY = /^reap-([1-9][0-9]*)-[\da-f-]+$/
const COPY_PRODUCER = /^copy-([1-9][0-9]*)$/
const PENDING_MAX_AGE_MS = 24 * 60 * 60_000

export type JournalVacuumRun = {
  directory: string
  compactPath: string
  identity: Pick<BigIntStats, 'dev' | 'ino'>
}

function compactionRoot(dbPath: string): string {
  return join(dirname(dbPath), '.journal-domain-compaction')
}

function sameFileIdentity(
  left: Pick<BigIntStats, 'dev' | 'ino'>,
  right: Pick<BigIntStats, 'dev' | 'ino'>
): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

async function openJournalCompactionDirectory(path: string) {
  return open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
}

export async function createJournalVacuumRun(dbPath: string): Promise<JournalVacuumRun> {
  const root = compactionRoot(dbPath)
  await mkdir(root, { recursive: true, mode: 0o700 })
  const directory = await mkdtemp(join(root, `run-${process.pid}-`))
  const identity = await lstat(directory, { bigint: true })
  return { directory, identity, compactPath: join(directory, JOURNAL_PENDING_COMPACT_FILE) }
}

async function matchesJournalVacuumDirectory(
  path: string,
  identity: JournalVacuumRun['identity']
): Promise<boolean> {
  const current = await lstat(path, { bigint: true })
  return current.isDirectory() && sameFileIdentity(identity, current)
}

/** Invalidation claims only this run, so a late cleanup cannot reach its successor. */
export async function removeJournalVacuumRun(run: JournalVacuumRun): Promise<void> {
  try {
    if (
      !RUN_DIRECTORY.test(basename(run.directory)) ||
      !(await matchesJournalVacuumDirectory(run.directory, run.identity))
    ) {
      return
    }
    const directory = join(dirname(run.directory), `reap-${process.pid}-${randomUUID()}`)
    await rename(run.directory, directory)
    if (await matchesJournalVacuumDirectory(directory, run.identity)) {
      await rm(directory, { recursive: true, force: true })
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
}

export async function publishJournalVacuumRun(
  run: JournalVacuumRun,
  manifest: JournalPendingVacuumSwapManifest
): Promise<void> {
  const contents = JSON.stringify(manifest)
  if (Buffer.byteLength(contents) > 8192) {
    throw new Error('Journal compaction manifest is too large')
  }
  const directory = await openJournalCompactionDirectory(run.directory)
  try {
    if (!sameFileIdentity(run.identity, await directory.stat({ bigint: true }))) {
      throw new Error('Journal compaction directory changed')
    }
    const target = journalDomainPendingManifestPath(
      join(run.directory, JOURNAL_PENDING_COMPACT_FILE)
    )
    const temporary = `${target}.tmp`
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(contents)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporary, target)
    await directory.sync()
    const root = await openJournalCompactionDirectory(dirname(run.directory))
    try {
      await root.sync()
    } finally {
      await root.close()
    }
  } finally {
    await directory.close()
  }
}

async function hasLiveCopyProducer(directory: string, isDead: (pid: number) => boolean) {
  return (await readdir(directory)).some((name) => {
    const producer = COPY_PRODUCER.exec(name)
    return producer && !isDead(Number(producer[1]))
  })
}

/** Startup discovers only. The maintenance caller also reaps expired and abandoned runs. */
export async function listPendingJournalVacuumRuns(
  dbPath: string,
  { now = Date.now(), reap = false, isDead = isProcessDead } = {}
): Promise<JournalVacuumRun[]> {
  const root = compactionRoot(dbPath)
  try {
    const pending: JournalVacuumRun[] = []
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const directory = join(root, entry.name)
      if (reap && REAP_DIRECTORY.test(entry.name)) {
        await rm(directory, { recursive: true, force: true })
        continue
      }
      const owner = RUN_DIRECTORY.exec(entry.name)
      if (!owner) {
        continue
      }
      try {
        const identity = await lstat(directory, { bigint: true })
        const run = {
          directory,
          identity,
          compactPath: join(directory, JOURNAL_PENDING_COMPACT_FILE)
        }
        const manifest = await readPendingSwapManifest(run.compactPath)
        const expired = now - Number(identity.mtimeMs) >= PENDING_MAX_AGE_MS
        if (manifest && !expired) {
          pending.push(run)
        } else if (
          reap &&
          (expired || isDead(Number(owner[1]))) &&
          (manifest || !(await hasLiveCopyProducer(directory, isDead)))
        ) {
          await removeJournalVacuumRun(run)
        }
      } catch (error) {
        if (!isDefinitiveAbsence(error)) {
          throw error
        }
      }
    }
    return pending
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return []
    }
    throw error
  }
}
