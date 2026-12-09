import { basename } from 'node:path'
import type { TemporaryArchiveFile } from './native-chat-temporary-archive-files'
import type { TemporaryStorageGit } from './native-chat-temporary-archive-git'

const generated = new Set([
  'node_modules',
  'dist',
  'build',
  '.next',
  '.turbo',
  '.cache',
  '.pnpm-store',
  'coverage',
  'out',
  '.parcel-cache',
  '.nuxt',
  '.output'
])

export async function temporaryIgnoredGeneratedPaths(
  path: string,
  git: TemporaryStorageGit
): Promise<string[]> {
  return (
    await git(path, [
      'ls-files',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--directory',
      '-z'
    ])
  )
    .split('\0')
    .filter((part) => part.endsWith('/') && generated.has(basename(part.slice(0, -1))))
    .map((part) => part.slice(0, -1))
}

export async function temporaryRecoveryFiles(
  path: string,
  head: string,
  files: TemporaryArchiveFile[],
  git: TemporaryStorageGit,
  indexFile: string
): Promise<{ files: TemporaryArchiveFile[]; deleted: string[] }> {
  const tracked = new Set((await git(path, ['ls-files', '-z'])).split('\0').filter(Boolean))
  const changed = new Set(
    head
      ? (
          await git(
            path,
            [
              '-c',
              'diff.autoRefreshIndex=true',
              'diff',
              '--no-renames',
              '--name-only',
              '-z',
              '--no-ext-diff',
              '--no-textconv',
              head
            ],
            undefined,
            undefined,
            indexFile
          )
        )
          .split('\0')
          .filter(Boolean)
      : tracked
  )
  const ignored = new Set(
    (await git(path, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z']))
      .split('\0')
      .filter(Boolean)
  )
  let ignoredBytes = 0
  const selected = files.filter((file) => {
    if (!file.path || file.path === '.git' || file.path.startsWith('.git/')) {
      return false
    }
    if (ignored.has(file.path)) {
      if (
        file.path.split('/').some((part) => generated.has(part)) ||
        /\.(tsbuildinfo|pyc|pyo)$/.test(file.path) ||
        file.path.endsWith('/.DS_Store') ||
        file.path === '.DS_Store'
      ) {
        return false
      }
      if (file.kind === 'file') {
        ignoredBytes += Number(file.identity.split(':')[3])
      }
    }
    return file.kind !== 'directory' && (!tracked.has(file.path) || changed.has(file.path))
  })
  if (ignoredBytes > 8 * 1024 ** 2) {
    throw new Error(
      'Non-generated ignored recovery files exceed the 8 MiB per-copy limit; checkout retained'
    )
  }
  const present = new Set(files.map((file) => file.path))
  const deleted = [...changed].filter((name) => !present.has(name))
  return { files: selected, deleted }
}
