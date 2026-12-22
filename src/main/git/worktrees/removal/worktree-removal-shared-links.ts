import { findContainingLink } from '../../../../shared/git/paths/git-shared-link-rows'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import { bulkPathspecCommands } from '../../source-control/git-pathspec'
import { forEachPorcelainV1Record } from '../../source-control/status/porcelain-v1-records'

/** Exclude only the untracked shared links tolerated by the caller. */
export async function getBlockingUntrackedStatusEntries(
  status: string,
  ignoredUntrackedPaths: readonly string[],
  execution: GitExecOptions,
  observedUntrackedLinks?: Set<string>
): Promise<string[]> {
  const ignored = ignoredUntrackedPaths
    .map((entry) =>
      entry
        .trim()
        .replace(/^[\\/]+/, '')
        .replace(/\\/g, '/')
    )
    .filter((entry) => entry && !entry.split('/').includes('..'))
  // Detach ignored Windows junctions too, before recursive cleanup can reach them.
  const windows = process.platform === 'win32' && !execution.wslDistro
  const junctions = new Set(windows && observedUntrackedLinks ? ignored : [])
  const blocking: string[] = []
  forEachPorcelainV1Record(status, (entry, originalPath) => {
    const link = entry.startsWith('?? ') && findContainingLink(entry.slice(3), ignored)
    if (link) {
      if (observedUntrackedLinks && (windows || entry.slice(3) !== link)) {
        junctions.add(link)
      } else {
        observedUntrackedLinks?.add(link)
      }
      return
    }
    blocking.push(originalPath ? `${entry.slice(0, 3)}${originalPath} -> ${entry.slice(3)}` : entry)
  })
  // Git for Windows reports files inside a junction. One untracked child cannot vouch for its siblings.
  if (junctions.size && !blocking.length) {
    const key = (path: string) => (windows ? path.toLowerCase() : path)
    const roots = new Set(Array.from(junctions, key))
    const trackedRoots = new Set<string>()
    for (const args of bulkPathspecCommands(
      ['ls-files', '-z', '--'],
      [...junctions],
      execution.cwd,
      execution,
      windows ? (path) => `:(literal,icase)${path}` : 'git'
    )) {
      const { stdout } = await gitExecFileAsync(args, execution)
      for (const tracked of stdout.split('\0')) {
        if (!tracked) {
          continue
        }
        const root = key(tracked)
        if (!roots.has(root)) {
          return [tracked]
        }
        trackedRoots.add(root)
      }
    }
    for (const link of junctions) {
      if (!trackedRoots.has(key(link))) {
        observedUntrackedLinks?.add(link)
      }
    }
  }
  return blocking
}
