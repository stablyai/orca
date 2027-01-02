import type { Stats } from 'node:fs'
import { lstat, readlink } from 'node:fs/promises'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import type { gitOptionsForWorktree } from '../../command-runner/git-runtime-options'
import {
  blobHash,
  compareHiddenFiles,
  type HiddenFile
} from '../../worktrees/removal/hidden-file-conversions'
import { BULK_CHUNK_SIZE, bulkPathspecCommands } from '../git-pathspec'
import { ignoreAbsence, parentGitPaths, worktreeHostPaths } from './tracked-restore-guard'

/** Output format findLocalFileInTheWay reads; callers add their own --diff-filter from A, M, D and T. */
export const INCOMING_DIFF_ARGS = [
  '--raw',
  '-r',
  '-z',
  '--no-renames',
  '--no-abbrev',
  '--ignore-submodules=none'
]
// About 1.5 million paths; a larger listing refuses the action.
export const INCOMING_DIFF_MAX_BUFFER = 256 * 1024 * 1024
const ENTRIES_PER_TURN = 5_000
// hash-object --stdin-paths cannot take a raw newline or leading quote.
const UNHASHABLE_PATH = /^"|[\r\n]/

/**
 * `incoming`: each path to write, null where no local file can match. `directories`: paths that
 * may already be a folder.
 */
async function readIncomingEntries(incomingDiff: string): Promise<{
  incoming: Map<string, { mode: string; oid: string } | null>
  directories: Set<string>
}> {
  const fields = incomingDiff.split('\0')
  const incoming = new Map<string, { mode: string; oid: string } | null>()
  // A parent folder or gitlink can reuse an existing directory; only a file there is in the way.
  const directories = new Set<string>()
  const removed = new Set<string>()
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (i > 0 && i % (2 * ENTRIES_PER_TURN) === 0) {
      await yieldToEventLoop()
    }
    const [, mode, oid] =
      /^:[0-7]{6} ([0-7]{6}) [0-9a-f]+ ([0-9a-f]+) [AMDT]$/.exec(fields[i]) ?? []
    const path = fields[i + 1]
    if (!mode || !oid || !path) {
      throw new Error('Could not read the incoming changes.')
    }
    if (mode === '000000') {
      removed.add(path)
      continue
    }
    if (mode === '160000') {
      directories.add(path)
    } else {
      const other = incoming.get(path)
      // No local file matches two different incoming versions.
      const differs = other === null || (other && (other.mode !== mode || other.oid !== oid))
      incoming.set(path, differs ? null : { mode, oid })
    }
    for (const parent of parentGitPaths(path)) {
      directories.add(parent)
    }
  }
  // Written and removed again: even a matching local file would be gone afterwards.
  for (const path of removed) {
    if (incoming.has(path)) {
      incoming.set(path, null)
    }
  }
  return { incoming, directories }
}

type LocalFileScope = { ignoredOnly?: boolean; includeHeadTree?: boolean }

/**
 * The first untracked local file that writing the incoming entries would replace or remove, unless
 * its content is the same. `ignoredOnly` counts only files Git ignores; `includeHeadTree` treats
 * files in HEAD as tracked even when the index no longer has them.
 */
export async function findLocalFileInTheWay(
  incomingDiff: string,
  execution: ReturnType<typeof gitOptionsForWorktree>,
  { ignoredOnly = false, includeHeadTree = false }: LocalFileScope
): Promise<string | null> {
  const { incoming, directories } = await readIncomingEntries(incomingDiff)
  const { stdout: root } = await gitExecFileAsync(['rev-parse', '--show-toplevel'], execution)
  const { hostWorktree, toHostPath } = worktreeHostPaths(root.replace(/\r?\n$/, ''), {
    ...execution,
    wslDistro: wslDistroForCommand(execution.cwd, execution.wslDistro) ?? undefined
  })
  const occupied = new Map<string, Stats>()
  await forEachWithConcurrency([...incoming.keys(), ...directories], 16, async (path) => {
    const stats = await lstat(toHostPath(path)).catch(ignoreAbsence)
    if (stats && (incoming.has(path) || !stats.isDirectory())) {
      occupied.set(path, stats)
    }
  })
  if (!occupied.size) {
    return null
  }
  const headTree = includeHeadTree ? ['--with-tree=HEAD'] : []
  if (occupied.size > BULK_CHUNK_SIZE) {
    // Most are tracked; one listing drops those instead of a lookup per chunk.
    let tail = ''
    await gitStreamStdout(['ls-files', '--cached', ...headTree, '--full-name', '-z', '--', ':/'], {
      cwd: execution.cwd,
      ...(execution.wslDistro ? { wslDistro: execution.wslDistro } : {}),
      ...(execution.signal ? { signal: execution.signal } : {}),
      ...(execution.admissionTier ? { admissionTier: execution.admissionTier } : {}),
      maxBuffer: INCOMING_DIFF_MAX_BUFFER,
      onStdout: (chunk) => {
        const paths = (tail + chunk).split('\0')
        tail = paths.pop() ?? ''
        for (const path of paths) {
          // A folder that replaced a tracked file can hold untracked files.
          if (!occupied.get(path)?.isDirectory()) {
            occupied.delete(path)
          }
        }
      }
    })
    if (!occupied.size) {
      return null
    }
  }
  const { stdout: ignoreCase } = await gitExecFileAsync(
    ['config', '--type=bool', '--default=false', '--get', 'core.ignorecase'],
    execution
  )
  const magic = ignoreCase.trim() === 'true' ? 'top,literal,icase' : 'top,literal'
  const sameNameFiles: HiddenFile[] = []
  for (const args of bulkPathspecCommands(
    [
      'ls-files',
      '--others',
      ...(ignoredOnly ? ['--ignored', '--exclude-standard'] : []),
      ...headTree,
      '--full-name',
      '-z',
      '--'
    ],
    [...occupied.keys()],
    execution.cwd,
    execution,
    (path) => `:(${magic})${path}`
  )) {
    const { stdout: found } = await gitExecFileAsync(args, execution)
    for (const path of found.split('\0').filter(Boolean)) {
      const file = incoming.get(path)
      const stats = occupied.get(path)
      if (!file || !stats) {
        return path
      }
      if (stats.isSymbolicLink() && file.mode === '120000') {
        const target = await readlink(toHostPath(path), { encoding: 'buffer' })
        const hash = blobHash({ oid: file.oid, size: target.length })
        if (hash.update(target).digest('hex') !== file.oid) {
          return path
        }
      } else if (stats.isFile() && !UNHASHABLE_PATH.test(path)) {
        sameNameFiles.push({ path, mode: file.mode, oid: file.oid, size: stats.size })
      } else {
        return path
      }
    }
  }
  const changed = await compareHiddenFiles(sameNameFiles, { ...execution, cwd: hostWorktree })
  return changed[0] ?? null
}
