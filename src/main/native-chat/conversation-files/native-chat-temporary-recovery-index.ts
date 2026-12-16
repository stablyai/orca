import { lstat, rm, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  checkedTemporaryArchivePath,
  temporaryArchiveDirectory
} from './native-chat-temporary-archive-files'
import {
  temporaryObjectDirectories,
  type TemporaryStorageGit
} from './native-chat-temporary-archive-git'
import { temporaryFlatObjectViews } from './native-chat-temporary-object-view'

export type TemporaryIndexReconstruction = {
  trees: boolean
  blobs: Map<string, string>
}

function temporaryIndexStageEntries(input: string) {
  return input
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const match = /^([0-7]{6}) ([0-9a-f]{40}) ([0-3])\t([\s\S]+)$/.exec(entry)
      if (!match) {
        throw new Error('Unverified recovery index entry')
      }
      const [, mode, oid, stage, path] = match
      return { mode, oid, stage, path }
    })
}

async function reconstructTemporaryIndexBlob(
  root: string,
  oid: string,
  entries: ReturnType<typeof temporaryIndexStageEntries>,
  regularFiles: ReadonlySet<string>,
  git: TemporaryStorageGit
): Promise<string | null> {
  const candidates = entries
    .filter(
      (entry) =>
        entry.oid === oid &&
        entry.stage === '0' &&
        regularFiles.has(entry.path) &&
        ['100644', '100755'].includes(entry.mode)
    )
    .slice(0, 8)
  for (const entry of candidates) {
    const path = checkedTemporaryArchivePath(root, entry.path)
    const info = await lstat(path).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (!info?.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 ** 2) {
      continue
    }
    if ((await git(root, ['hash-object', '--no-filters', '--', path])).trim() !== oid) {
      continue
    }
    if ((await git(root, ['hash-object', '-w', '--no-filters', '--', path])).trim() !== oid) {
      throw new Error('Checkout changed while reconstructing indexed blob data')
    }
    return path
  }
  return null
}

export async function temporaryRecoveryIndexTree(
  store: string,
  git: TemporaryStorageGit,
  rebuildTrees = false
): Promise<string> {
  const stages = new Map<string, string[]>()
  for (const { mode, oid, stage, path } of temporaryIndexStageEntries(
    await git(store, ['ls-files', '--stage', '-z'])
  )) {
    const entries = stages.get(stage) ?? []
    entries.push(`${mode} ${oid} 0\t${path}\0`)
    stages.set(stage, entries)
  }
  if (![...stages.keys()].some((stage) => stage !== '0')) {
    if (!rebuildTrees) {
      return (await git(store, ['write-tree', '--missing-ok'])).trim()
    }
    stages.set('0', stages.get('0') ?? [])
  }
  const trees: string[] = []
  for (const [stage, entries] of stages) {
    // Rebuild from entries so a stale cache-tree cannot hide missing tree objects.
    await git(store, ['read-tree', '--empty'])
    if (entries.length) {
      await git(store, ['update-index', '-z', '--index-info'], entries.join(''))
    }
    const tree = (await git(store, ['write-tree', '--missing-ok'])).trim()
    if (stages.size === 1 && stage === '0') {
      return tree
    }
    trees.push(`040000 tree ${tree}\tstage-${stage}\n`)
  }
  return (await git(store, ['mktree'], trees.join(''))).trim()
}

export async function recoverTemporaryIndexTrees<T>(
  context: {
    path: string
    directory: string
    commonDirectory: string
    indexFile: string
    stagedEntries: string
    git: TemporaryStorageGit
    signal: AbortSignal
    reconstruction: TemporaryIndexReconstruction
    regularFiles: ReadonlySet<string>
  },
  error: unknown,
  select: (git: TemporaryStorageGit) => Promise<T>
): Promise<T> {
  const missingTree =
    error instanceof Error
      ? /fatal: unable to read tree \(([0-9a-f]{40})\)/.exec(error.message)?.[1]
      : undefined
  const missingBlob =
    error instanceof Error
      ? /fatal: unable to read ([0-9a-f]{40})(?:\s|$)/.exec(error.message)?.[1]
      : undefined
  if (!missingTree && !missingBlob) {
    throw error
  }
  const {
    path,
    directory,
    commonDirectory,
    indexFile,
    stagedEntries,
    git,
    signal,
    reconstruction,
    regularFiles
  } = context
  const entries = temporaryIndexStageEntries(stagedEntries)
  const objects = join(directory, '.index-objects')
  const views = join(directory, '.index-object-views')
  try {
    await temporaryArchiveDirectory(objects)
    await temporaryArchiveDirectory(join(objects, 'info'))
    const privateGit: TemporaryStorageGit = (cwd, args, input, childSignal) =>
      git(cwd, args, input, childSignal ?? signal, indexFile, objects)
    await privateGit(path, ['read-tree', '--empty'])
    if (stagedEntries) {
      await privateGit(path, ['update-index', '-z', '--index-info'], stagedEntries)
    }
    await temporaryRecoveryIndexTree(path, privateGit, true)
    if (missingTree) {
      const rebuilt = await lstat(
        join(objects, missingTree.slice(0, 2), missingTree.slice(2))
      ).catch(() => null)
      if (!rebuilt?.isFile() || rebuilt.isSymbolicLink()) {
        throw error
      }
    }
    // Attach read-only suppliers after writes so Git cannot freshen their loose objects.
    const alternates = await temporaryFlatObjectViews(
      views,
      await temporaryObjectDirectories(join(commonDirectory, 'objects'))
    )
    const alternatePath = join(objects, 'info', 'alternates')
    const alternateContents = `${alternates.map((value) => value.split(sep).join('/')).join('\n')}\n`
    await privateGit(path, ['read-tree', '--empty'])
    if (stagedEntries) {
      await privateGit(path, ['update-index', '-z', '--index-info'], stagedEntries)
    }
    for (let attempt = 0; attempt < 128; attempt++) {
      await writeFile(alternatePath, alternateContents, { mode: 0o600 })
      try {
        return await select(privateGit)
      } catch (failure) {
        const oid =
          failure instanceof Error
            ? /fatal: unable to read ([0-9a-f]{40})(?:\s|$)/.exec(failure.message)?.[1]
            : undefined
        if (!oid || reconstruction.blobs.has(oid)) {
          throw failure
        }
        await rm(alternatePath)
        const source = await reconstructTemporaryIndexBlob(
          path,
          oid,
          entries,
          regularFiles,
          privateGit
        )
        if (!source) {
          throw failure
        }
        reconstruction.blobs.set(oid, source)
      }
    }
    throw new Error('Private Git reconstruction exceeded its object limit; checkout retained')
  } finally {
    await rm(objects, { recursive: true, force: true })
    await rm(views, { recursive: true, force: true })
  }
}
