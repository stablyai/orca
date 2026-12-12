import { runProcessSync } from '@orca/process-host'
import { dirname, resolve } from 'node:path'

// Why: in a blob:none checkout `git show` fetches the blob from the remote, so the
// budget covers a network round trip, not just a local object read.
const GIT_TIMEOUT_MS = 60_000

/** A timeout or kill leaves stderr empty, so name the command and how it ended. */
function describeGitBaselineFailure(args, result, timeoutMs) {
  const reason = result.timedOut
    ? `timed out after ${timeoutMs / 1000}s`
    : result.outputTruncated
      ? 'output exceeded the read limit'
      : result.signal
        ? `was killed by ${result.signal}`
        : `exited with code ${result.code}`
  const stderr = result.stderr.trim()
  return `Cannot read pinned Git baseline sources: git ${args.join(' ')} ${reason}${stderr ? `: ${stderr}` : ''}`
}

export function readGitBaselineSources(repo, ref, sources) {
  const historicalPaths = new Map(
    [...sources].map(([current, historical]) => [current, historical.slice(ref.length + 1)])
  )
  const candidates = [...historicalPaths].flatMap(([current, historical]) => [current, historical])
  const read = (args, maxOutputBytes) => {
    const result = runProcessSync({
      program: 'git',
      args,
      cwd: repo,
      timeoutMs: GIT_TIMEOUT_MS,
      maxOutputBytes,
      env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' }
    })
    if (result.code !== 0 || result.outputTruncated) {
      throw new Error(describeGitBaselineFailure(args, result, GIT_TIMEOUT_MS))
    }
    return result.stdout
  }
  const available = new Set(
    read(['ls-tree', '--name-only', ref, '--', ...candidates], 64 * 1024)
      .trim()
      .split('\n')
  )
  return new Map(
    [...historicalPaths].map(([current, historical]) => {
      const source = available.has(current)
        ? current
        : available.has(historical)
          ? historical
          : null
      if (!source) {
        throw new Error(`Pinned Git baseline source is absent: ${ref}:${current}`)
      }
      return [
        resolve(repo, current),
        {
          contents: read(['show', `${ref}:${source}`], 16 * 1024 * 1024),
          resolveDir: dirname(resolve(repo, source))
        }
      ]
    })
  )
}
