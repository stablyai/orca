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
  const junctions = new Set<string>()
  const blocking: string[] = []
  forEachPorcelainV1Record(status, (entry, originalPath) => {
    const link = entry.startsWith('?? ') && findContainingLink(entry.slice(3), ignored)
    if (link) {
      if (observedUntrackedLinks && entry.slice(3) !== link) {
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
    for (const args of bulkPathspecCommands(
      ['ls-files', '-z', '--'],
      [...junctions],
      execution.cwd,
      execution,
      'git'
    )) {
      const { stdout } = await gitExecFileAsync(args, execution)
      if (stdout) {
        return [stdout.split('\0', 1)[0]]
      }
    }
    for (const link of junctions) {
      observedUntrackedLinks?.add(link)
    }
  }
  return blocking
}
