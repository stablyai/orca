import { link, mkdir, open, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hasErrorCode, isFileMissing } from '../../../../shared/errors/errno-code'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { PACK_INDEX_TIMEOUT_MS } from './repo-pack-index-state'
import {
  hasActiveGcPid,
  supportsGeometricMaintenance,
  withoutLegacyGitConfigEnv
} from './repo-pack-repack-guards'

// Below this, waiting for Git's own maintenance costs less than a second full index write.
export const HELD_LOCK_UNINDEXED_PACK_THRESHOLD = 512
const SCRATCH_NAME = 'orca-pack-index-scratch'
// Far past PACK_INDEX_TIMEOUT_MS, so only a crashed attempt's directory is ever this old.
const SCRATCH_ABANDONED_MS = 60 * 60_000
const LINK_BATCH = 256
const PNAM_CHUNK = 0x504e414d

type FileIdentity = string | undefined

async function readIdentity(file: string): Promise<FileIdentity> {
  try {
    const info = await stat(file, { bigint: true })
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}`
  } catch (error) {
    if (isFileMissing(error)) {
      return undefined
    }
    throw error
  }
}

/** Pack stems a multi-pack-index covers; undefined when there is none or it is not a SHA-1 index. */
export async function readIndexedPackStems(file: string): Promise<Set<string> | undefined> {
  const handle = await open(file, 'r').catch((error: unknown) => {
    if (isFileMissing(error)) {
      return undefined
    }
    throw error
  })
  if (!handle) {
    return undefined
  }
  try {
    const header = Buffer.alloc(12)
    await handle.read(header, 0, 12, 0)
    if (header.toString('latin1', 0, 4) !== 'MIDX' || header[5] !== 1) {
      return undefined
    }
    const table = Buffer.alloc((header[6] + 1) * 12)
    await handle.read(table, 0, table.length, 12)
    for (let at = 0; at + 24 <= table.length; at += 12) {
      if (table.readUInt32BE(at) === PNAM_CHUNK) {
        const start = Number(table.readBigUInt64BE(at + 4))
        const names = Buffer.alloc(Number(table.readBigUInt64BE(at + 16)) - start)
        await handle.read(names, 0, names.length, start)
        return new Set(
          names
            .toString('latin1')
            .split('\0')
            .filter(Boolean)
            .map((name) => name.replace(/\.(?:idx|pack)$/, ''))
        )
      }
    }
    return undefined
  } finally {
    await handle.close()
  }
}

/** Packs Git can read now: it publishes `.idx` last, so both files mean the pack is complete. */
async function listCompletePackStems(directory: string): Promise<string[]> {
  const names = new Set(await readdir(directory))
  return [...names]
    .filter((name) => name.startsWith('pack-') && name.endsWith('.idx'))
    .map((name) => name.slice(0, -'.idx'.length))
    .filter((stem) => names.has(`${stem}.pack`))
}

async function claimScratch(commonDir: string): Promise<string | undefined> {
  const scratch = join(commonDir, SCRATCH_NAME)
  const existing = await stat(scratch).catch(() => undefined)
  if (existing && Date.now() - existing.mtimeMs > SCRATCH_ABANDONED_MS) {
    await rm(scratch, { recursive: true, force: true })
  }
  try {
    await mkdir(scratch)
    return scratch
  } catch (error) {
    if (hasErrorCode(error, 'EEXIST')) {
      return undefined
    }
    throw error
  }
}

/**
 * Swap `built` in under Git's own index lock. A repack publishes its index before deleting packs, so
 * while we hold that lock, every pack present means Git's later write will still replace this one.
 */
async function publishIndex(args: {
  built: string
  live: string
  expected: FileIdentity
  directory: string
  stems: readonly string[]
}): Promise<boolean> {
  const lock = `${args.live}.lock`
  try {
    await link(args.built, lock)
  } catch (error) {
    if (hasErrorCode(error, 'EEXIST')) {
      return false
    }
    throw error
  }
  let published = false
  try {
    const present = new Set(await readdir(args.directory))
    if (
      (await readIdentity(args.live)) === args.expected &&
      args.stems.every((stem) => present.has(`${stem}.pack`) && present.has(`${stem}.idx`))
    ) {
      await rename(lock, args.live)
      published = true
    }
  } finally {
    if (!published) {
      await rm(lock, { force: true })
    }
  }
  return published
}

/** Only a geometric run publishes its index before deleting packs; gc and incremental-repack do not. */
async function allowsHeldLockWrite(
  repoPath: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal
): Promise<boolean> {
  const options = {
    cwd: repoPath,
    hostGit: true as const,
    admissionTier: 'background' as const,
    signal
  }
  const { stdout: version } = await gitExecFileAsync(['--version'], { ...options, env })
  if (!supportsGeometricMaintenance(version.trim())) {
    return false
  }
  const { stdout: config } = await gitExecFileAsync(['config', '--list', '-z'], {
    ...options,
    env: withoutLegacyGitConfigEnv(env)
  })
  const values = new Map(
    config
      .split('\0')
      .filter(Boolean)
      .map((record) => {
        const separator = record.indexOf('\n')
        return separator === -1
          ? ([record, 'true'] as const)
          : ([record.slice(0, separator), record.slice(separator + 1).toLowerCase()] as const)
      })
  )
  return (
    // Geometric is also Git's default when no strategy is set.
    (values.get('maintenance.strategy') ?? 'geometric') === 'geometric' &&
    !values.has('maintenance.gc.enabled') &&
    !values.has('maintenance.incremental-repack.enabled') &&
    values.get('core.multipackindex') !== 'false' &&
    // The scratch repository would not inherit either of these.
    !values.has('core.sharedrepository') &&
    (values.get('extensions.objectformat') ?? 'sha1') === 'sha1'
  )
}

/**
 * Git's own maintenance can hold its lock for hours, and new packs stay unindexed the whole time.
 * Build the index beside the store, then publish it only if no pack it names has gone.
 */
export async function writePackIndexUnderHeldLock(args: {
  repoPath: string
  commonDir: string
  env: NodeJS.ProcessEnv
  signal: AbortSignal
  canWrite: () => boolean
}): Promise<'written' | 'deferred'> {
  const { commonDir, signal } = args
  const blocked = async (): Promise<boolean> =>
    signal.aborted || !args.canWrite() || (await hasActiveGcPid(commonDir))
  if (process.platform === 'win32' || (await blocked())) {
    return 'deferred'
  }
  const directory = join(commonDir, 'objects', 'pack')
  const live = join(directory, 'multi-pack-index')
  const expected = await readIdentity(live)
  const indexed = await readIndexedPackStems(live)
  const stems = await listCompletePackStems(directory)
  const unindexed = stems.filter((stem) => !indexed?.has(stem)).length
  if (
    unindexed < HELD_LOCK_UNINDEXED_PACK_THRESHOLD ||
    !(await allowsHeldLockWrite(args.repoPath, args.env, signal)) ||
    (await blocked())
  ) {
    return 'deferred'
  }
  const scratch = await claimScratch(commonDir)
  if (!scratch) {
    return 'deferred'
  }
  try {
    const scratchPacks = join(scratch, 'objects', 'pack')
    await mkdir(scratchPacks, { recursive: true })
    await mkdir(join(scratch, 'refs'))
    await writeFile(join(scratch, 'HEAD'), 'ref: refs/heads/none\n')
    await writeFile(
      join(scratch, 'config'),
      '[core]\n\trepositoryformatversion = 0\n\tbare = true\n'
    )
    const files = stems.flatMap((stem) => [`${stem}.pack`, `${stem}.idx`])
    for (let at = 0; at < files.length; at += LINK_BATCH) {
      if (signal.aborted) {
        return 'deferred'
      }
      await Promise.all(
        files
          .slice(at, at + LINK_BATCH)
          .map((file) => symlink(join(directory, file), join(scratchPacks, file)))
      )
    }
    await gitExecFileAsync(['--git-dir', scratch, 'multi-pack-index', 'write'], {
      cwd: scratch,
      hostGit: true,
      env: args.env,
      admissionTier: 'background',
      timeout: PACK_INDEX_TIMEOUT_MS,
      signal
    })
    if (await blocked()) {
      return 'deferred'
    }
    const built = join(scratchPacks, 'multi-pack-index')
    return (await publishIndex({ built, live, expected, directory, stems }))
      ? 'written'
      : 'deferred'
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
