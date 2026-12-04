import { readFile, readlink, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  buildCheckpointEnv,
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'

const LIST_MAX_BUFFER = 16 * 1024 * 1024

export type CaptureIndexMeta = {
  scope: string
  cwd: string
  tree: string
  fingerprint: string
}

export type CaptureIndexLocation = {
  scope: string
  cwd: string
  directory: string
}

export function parseCaptureIndexMeta(raw: string): CaptureIndexMeta | null {
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const scope = 'scope' in parsed ? parsed.scope : undefined
  const cwd = 'cwd' in parsed ? parsed.cwd : undefined
  const tree = 'tree' in parsed ? parsed.tree : undefined
  const fingerprint = 'fingerprint' in parsed ? parsed.fingerprint : undefined
  if (
    typeof scope !== 'string' ||
    typeof cwd !== 'string' ||
    typeof tree !== 'string' ||
    typeof fingerprint !== 'string'
  ) {
    return null
  }
  return { scope, cwd, tree, fingerprint }
}

export async function noLongerStaged(
  target: CheckpointGitTarget,
  topLevel: string,
  paths: readonly string[]
): Promise<Set<string> | undefined> {
  const stdin = paths.map((entry) => `./${entry}\0`).join('')
  const ignored = await runCheckpointGit(
    { ...target, cwd: topLevel },
    ['check-ignore', '--no-index', '-z', '--stdin'],
    { stdin, allowNonZeroExit: true, maxBuffer: Math.max(Buffer.byteLength(stdin) + 1024, 65_536) }
  )
  if (ignored.exitCode > 1) {
    return undefined
  }
  const ignoredPaths = new Set(
    ignored.stdout.split('\0').map((entry) => entry.replace(/^\.\//, ''))
  )
  const directories = new Set<string>()
  for (const entryPath of paths) {
    for (
      let end = entryPath.lastIndexOf('/');
      end > 0 && !directories.has(entryPath.slice(0, end));
      end = entryPath.lastIndexOf('/', end - 1)
    ) {
      directories.add(entryPath.slice(0, end))
    }
  }
  const repositories = new Set<string>()
  const queue = [...directories]
  const workers = Math.min(16, queue.length)
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (queue.length > 0 && !target.signal?.aborted) {
        const directory = queue.pop()
        if (!directory) {
          break
        }
        try {
          await stat(path.join(topLevel, directory, '.git'))
          repositories.add(directory)
        } catch {
          // Not a nested git repository.
        }
      }
    })
  )
  if (target.signal?.aborted) {
    return undefined
  }
  const insideRepo = (entryPath: string): boolean => {
    for (let end = entryPath.lastIndexOf('/'); end > 0; end = entryPath.lastIndexOf('/', end - 1)) {
      if (repositories.has(entryPath.slice(0, end))) {
        return true
      }
    }
    return false
  }
  return new Set(paths.filter((entryPath) => ignoredPaths.has(entryPath) || insideRepo(entryPath)))
}

export async function isCaptureIndexUnchanged(input: {
  target: CheckpointGitTarget
  location: CaptureIndexLocation
  readFingerprint: () => Promise<string>
  topLevel: string
  prefix: string
  head: string
  tree: string
}): Promise<boolean> {
  try {
    const meta = parseCaptureIndexMeta(
      await readFile(path.join(input.location.directory, 'meta.json'), 'utf8')
    )
    if (
      !meta ||
      meta.tree !== input.tree ||
      meta.scope !== input.location.scope ||
      meta.cwd !== input.location.cwd ||
      meta.fingerprint !== (await input.readFingerprint())
    ) {
      return false
    }
    const status = await runCheckpointGit(
      input.target,
      [
        ...CHECKPOINT_INDEX_CONFIG,
        'status',
        '--porcelain=v2',
        '--branch',
        '-z',
        '--no-renames',
        '--untracked-files=all',
        '--ignore-submodules=dirty',
        '--',
        '.'
      ],
      {
        env: buildCheckpointEnv({
          GIT_INDEX_FILE: path.join(input.location.directory, `index.${meta.tree}`),
          GIT_OPTIONAL_LOCKS: '0'
        }),
        maxBuffer: LIST_MAX_BUFFER
      }
    )
    let head: string | undefined
    const added: string[] = []
    const deleted: string[] = []
    for (const record of status.stdout.split('\0')) {
      if (record === '') {
        continue
      }
      if (record.startsWith('# ')) {
        if (record.startsWith('# branch.oid ')) {
          head = record.slice(13)
        }
        continue
      }
      if (record.startsWith('? ')) {
        if (record.slice(2).startsWith(input.prefix)) {
          return false
        }
        continue
      }
      const fields = record.split(' ')
      if (fields[0] !== '1' || fields.length < 9) {
        return false
      }
      const [, state = '', , , indexMode] = fields
      const entryPath = fields.slice(8).join(' ')
      if (!entryPath.startsWith(input.prefix)) {
        if (state[0] !== '.') {
          return false
        }
        continue
      }
      if (state[1] !== '.') {
        return false
      }
      if (state[0] !== 'A' && state[0] !== 'D') {
        continue
      }
      if (entryPath.includes('\uFFFD')) {
        return false
      }
      if (state[0] === 'D') {
        deleted.push(entryPath)
        continue
      }
      if (indexMode === '160000') {
        return false
      }
      added.push(entryPath)
    }
    if (head !== input.head) {
      return false
    }
    if (deleted.length > 0) {
      const queue = [...deleted]
      let anyRestored = false
      const workers = Math.min(16, queue.length)
      await Promise.all(
        Array.from({ length: workers }, async () => {
          while (!anyRestored && queue.length > 0 && !input.target.signal?.aborted) {
            const entryPath = queue.pop()
            if (!entryPath) {
              break
            }
            const file = path.join(input.topLevel, entryPath)
            try {
              await stat(file)
              anyRestored = true
              return
            } catch {
              try {
                await readlink(file)
                anyRestored = true
                return
              } catch {
                // Still absent on disk.
              }
            }
          }
        })
      )
      if (anyRestored || input.target.signal?.aborted) {
        return false
      }
    }
    if (added.length === 0) {
      return true
    }
    return (await noLongerStaged(input.target, input.topLevel, added))?.size === 0
  } catch {
    return false
  }
}

export async function attributesChangedBetweenTrees(input: {
  target: CheckpointGitTarget
  previousTree: string
  tree: string
  env: NodeJS.ProcessEnv
}): Promise<boolean> {
  const result = await runCheckpointGit(
    input.target,
    [
      'diff-tree',
      '-r',
      '-z',
      '--name-only',
      '--no-renames',
      input.previousTree,
      input.tree,
      '--',
      ':(top,glob)**/.gitattributes'
    ],
    { env: input.env }
  )
  return result.stdout.length > 0
}
