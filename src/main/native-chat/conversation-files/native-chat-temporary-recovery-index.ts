import { lstat, rm, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { temporaryArchiveDirectory } from './native-chat-temporary-archive-files'
import {
  temporaryObjectDirectories,
  type TemporaryStorageGit
} from './native-chat-temporary-archive-git'
import { temporaryFlatObjectViews } from './native-chat-temporary-object-view'

export async function temporaryRecoveryIndexTree(
  store: string,
  git: TemporaryStorageGit,
  rebuildTrees = false
): Promise<string> {
  const stages = new Map<string, string[]>()
  for (const entry of (await git(store, ['ls-files', '--stage', '-z']))
    .split('\0')
    .filter(Boolean)) {
    const match = /^([0-7]{6}) ([0-9a-f]{40}) ([0-3])\t([\s\S]+)$/.exec(entry)
    if (!match) {
      throw new Error('Unverified recovery index entry')
    }
    const [, mode, oid, stage, path] = match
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
  },
  error: unknown,
  select: (git: TemporaryStorageGit) => Promise<T>
): Promise<T> {
  const missing =
    error instanceof Error
      ? /fatal: unable to read tree \(([0-9a-f]{40})\)/.exec(error.message)?.[1]
      : undefined
  if (!missing) {
    throw error
  }
  const { path, directory, commonDirectory, indexFile, stagedEntries, git } = context
  const objects = join(directory, '.index-objects')
  const views = join(directory, '.index-object-views')
  try {
    await temporaryArchiveDirectory(objects)
    await temporaryArchiveDirectory(join(objects, 'info'))
    const privateGit: TemporaryStorageGit = (cwd, args, input, signal) =>
      git(cwd, args, input, signal, indexFile, objects)
    await privateGit(path, ['read-tree', '--empty'])
    if (stagedEntries) {
      await privateGit(path, ['update-index', '-z', '--index-info'], stagedEntries)
    }
    await temporaryRecoveryIndexTree(path, privateGit, true)
    const rebuilt = await lstat(join(objects, missing.slice(0, 2), missing.slice(2))).catch(
      () => null
    )
    if (!rebuilt?.isFile() || rebuilt.isSymbolicLink()) {
      throw error
    }
    // Attach read-only suppliers after writes so Git cannot freshen their loose objects.
    const alternates = await temporaryFlatObjectViews(
      views,
      await temporaryObjectDirectories(join(commonDirectory, 'objects'))
    )
    await writeFile(
      join(objects, 'info', 'alternates'),
      `${alternates.map((value) => value.split(sep).join('/')).join('\n')}\n`,
      { mode: 0o600 }
    )
    await privateGit(path, ['read-tree', '--empty'])
    if (stagedEntries) {
      await privateGit(path, ['update-index', '-z', '--index-info'], stagedEntries)
    }
    return await select(privateGit)
  } finally {
    await rm(objects, { recursive: true, force: true })
    await rm(views, { recursive: true, force: true })
  }
}
