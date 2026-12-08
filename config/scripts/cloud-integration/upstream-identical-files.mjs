// Orca Cloud: changed-code checks on a cloud/integration PR that brings in newer upstream main (a desktop sync).
// premerge-check.sh sets ORCA_CODE_QUALITY_UPSTREAM to that upstream commit only for such PRs. A file identical to
// that upstream tree is upstream's own code, not the PR's change, so the changed-code checks skip it; everything the
// merge resolution or cloud code touched is still checked. Unset (every other PR, and upstream CI): files pass through.
import { execFileSync } from 'node:child_process'

export function withoutUpstreamIdenticalFiles(
  root,
  files,
  upstream = process.env.ORCA_CODE_QUALITY_UPSTREAM
) {
  if (!upstream) {
    return files
  }
  const differing = new Set(
    execFileSync('git', ['diff', '--name-only', '-z', upstream, '--'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024
    })
      .split('\0')
      .filter(Boolean)
  )
  return files.filter((file) => differing.has(file))
}
