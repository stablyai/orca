import { temporaryFlatObjectViews } from './native-chat-temporary-object-view'
import { copyFile, lstat, open, readFile, rm, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import {
  temporaryArchiveDirectory,
  temporaryArchiveDigest
} from './native-chat-temporary-archive-files'
import {
  temporaryObjectDirectories,
  type TemporaryStorageGit
} from './native-chat-temporary-archive-git'
import type { TemporaryCheckoutSnapshot } from './native-chat-temporary-checkout-inspection'
import type { CompactTemporaryRecoveryRecord } from './native-chat-temporary-recovery-record'

export type TemporaryRecoveryMetadata = Omit<
  CompactTemporaryRecoveryRecord,
  'checkpoint' | 'bundle' | 'bundleDigest'
>

export const TEMPORARY_RECOVERY_MERGE_REFS = [
  'MERGE_HEAD',
  'AUTO_MERGE',
  'ORIG_HEAD',
  'MERGE_AUTOSTASH'
] as const

async function temporaryRecoveryIndexTree(
  store: string,
  git: TemporaryStorageGit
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
    return (await git(store, ['write-tree', '--missing-ok'])).trim()
  }
  const trees: string[] = []
  for (const [stage, entries] of stages) {
    // Separate trees retain every conflict version, including file/directory conflicts.
    await git(store, ['read-tree', '--empty'])
    await git(store, ['update-index', '-z', '--index-info'], entries.join(''))
    const tree = (await git(store, ['write-tree', '--missing-ok'])).trim()
    trees.push(`040000 tree ${tree}\tstage-${stage}\n`)
  }
  return (await git(store, ['mktree'], trees.join(''))).trim()
}

export async function createTemporaryRecoveryBundle(
  directory: string,
  snapshot: TemporaryCheckoutSnapshot,
  metadata: TemporaryRecoveryMetadata,
  git: TemporaryStorageGit,
  additionalObjects: readonly string[] = []
): Promise<{ checkpoint: string; bundleDigest: string }> {
  const store = join(directory, '.packing.git')
  const verifier = join(directory, '.verification.git')
  try {
    const alternates = `${(
      await temporaryFlatObjectViews(join(directory, '.object-views'), [
        ...new Set([
          ...(await temporaryObjectDirectories(join(snapshot.commonDirectory, 'objects'))),
          ...additionalObjects
        ])
      ])
    )
      .map((path) => path.split(sep).join('/'))
      .join('\n')}\n`
    for (const path of [store, verifier]) {
      await temporaryArchiveDirectory(path)
      await git(path, ['-c', 'init.defaultObjectFormat=sha1', 'init', '--bare', '--template='])
      if (path === verifier) {
        await writeFile(join(path, 'objects', 'info', 'alternates'), alternates, { mode: 0o600 })
      }
    }
    const sourceIndex = join(snapshot.gitDirectory, 'index')
    await ((await lstat(sourceIndex).catch(() => null))
      ? copyFile(sourceIndex, join(store, 'index'))
      : git(store, ['read-tree', '--empty']))
    const staged = await temporaryRecoveryIndexTree(store, git)
    await writeFile(join(store, 'objects', 'info', 'alternates'), alternates, { mode: 0o600 })
    const mergeRoots: string[] = []
    const mergeTrees: string[] = []
    for (const name of TEMPORARY_RECOVERY_MERGE_REFS) {
      if (!metadata.files.some((file) => file.path === `.git/${name}`)) {
        continue
      }
      const path = join(snapshot.gitDirectory, name)
      if ((await lstat(path)).size > 64 * 1024) {
        throw new Error('Recovery merge references exceed their size limit')
      }
      const oids = (await readFile(path, 'utf8')).trim().split(/\r?\n/)
      if ((name !== 'MERGE_HEAD' && oids.length !== 1) || mergeRoots.length + oids.length > 256) {
        throw new Error('Too many recovery merge references')
      }
      for (const oid of oids) {
        if (!/^[0-9a-f]{40}$/.test(oid)) {
          throw new Error('Invalid recovery merge reference')
        }
        const type = (await git(store, ['cat-file', '-t', oid])).trim()
        if (type !== (name === 'AUTO_MERGE' ? 'tree' : 'commit')) {
          throw new Error('Unexpected recovery merge object type')
        }
        mergeRoots.push(oid)
        if (type === 'tree') {
          mergeTrees.push(`040000 tree ${oid}\tauto-merge\n`)
        }
      }
    }
    const blob = (
      await git(store, ['hash-object', '-w', '--stdin'], JSON.stringify(metadata))
    ).trim()
    const tree = (
      await git(
        store,
        ['mktree'],
        `100644 blob ${blob}\tmanifest.json\n040000 tree ${staged}\tstaging\n${mergeTrees.join('')}`
      )
    ).trim()
    const roots = [
      ...new Set([
        ...metadata.refs.map((ref) => ref.oid),
        ...mergeRoots,
        ...(snapshot.head ? [snapshot.head] : [])
      ])
    ]
    const parents: string[] = []
    const types = roots.length
      ? (
          await git(
            store,
            ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
            roots.map((oid) => `${oid}\n`).join('')
          )
        )
          .trim()
          .split('\n')
      : []
    if (types.length !== roots.length) {
      throw new Error('Recovery object classification is incomplete')
    }
    for (const [index, oid] of roots.entries()) {
      const match = /^([0-9a-f]{40}) (commit|tag|tree|blob)$/.exec(types[index])
      if (!match || match[1] !== oid) {
        throw new Error('Recovery object is unavailable or unverified')
      }
      const type = match[2]
      if (type === 'commit') {
        parents.push(oid)
      } else if (type === 'tag') {
        try {
          parents.push((await git(store, ['rev-parse', `${oid}^{commit}`])).trim())
        } catch {
          /* Non-commit tag is kept by its explicit bundle ref. */
        }
      }
    }
    const checkpoint = (
      await git(
        store,
        ['hash-object', '-t', 'commit', '-w', '--stdin'],
        `tree ${tree}\n${[...new Set(parents)].map((parent) => `parent ${parent}\n`).join('')}author Orca recovery <recovery@orca.invalid> 0 +0000\ncommitter Orca recovery <recovery@orca.invalid> 0 +0000\n\nTemporary recovery\n`
      )
    ).trim()
    await git(
      store,
      ['update-ref', '--stdin'],
      `update refs/heads/recovery ${checkpoint}\n${roots.map((oid) => `update refs/orca-preserved/${oid} ${oid}\n`).join('')}`
    )
    const excluded = [...new Set(metadata.bases.flatMap((base) => base.refs.map((ref) => ref.oid)))]
    const bundle = join(directory, 'work.bundle')
    await git(
      store,
      ['bundle', 'create', bundle, '--all', '--stdin'],
      excluded.map((oid) => `^${oid}\n`).join('')
    )
    const handle = await open(bundle, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
    await git(verifier, ['bundle', 'verify', bundle])
    await git(verifier, ['bundle', 'unbundle', bundle])
    await git(verifier, [
      'fsck',
      '--connectivity-only',
      '--no-dangling',
      '--no-reflogs',
      checkpoint
    ])
    return { checkpoint, bundleDigest: await temporaryArchiveDigest(bundle) }
  } finally {
    await rm(store, { recursive: true, force: true })
    await rm(verifier, { recursive: true, force: true })
    await rm(join(directory, '.object-views'), { recursive: true, force: true })
  }
}
