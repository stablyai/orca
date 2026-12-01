import { execFileSync } from 'node:child_process'

const FULL_COMMIT_PATTERN = /^[0-9a-f]{40}$/

// Pin official skill installs to the full build commit so installed and bundled skills agree on every channel.
export function resolveBuildSourceCommit() {
  // Why: a release source archive has no git checkout (or sits inside an unrelated one), so a
  // packager building from it passes the commit it was made from; `git get-tar-commit-id` reads it
  // from a GitHub archive. ORCA_BUILD_COMMIT is not reused: packaging steps set it to short hashes.
  const archiveCommit = process.env.ORCA_BUILD_SOURCE_COMMIT?.trim()
  if (archiveCommit) {
    if (!FULL_COMMIT_PATTERN.test(archiveCommit)) {
      throw new Error(`ORCA_BUILD_SOURCE_COMMIT is "${archiveCommit}", not a full commit hash.`)
    }
    return archiveCommit
  }
  let commit = ''
  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch (error) {
    throw new Error(
      `Could not read the source commit with \`git rev-parse HEAD\`: ${
        error instanceof Error ? error.message : String(error)
      }. Orca builds must run from a git checkout, or with ORCA_BUILD_SOURCE_COMMIT set to the full commit of their source archive, so official skills can pin to it.`
    )
  }
  if (!FULL_COMMIT_PATTERN.test(commit)) {
    throw new Error(`\`git rev-parse HEAD\` returned "${commit}", not a full commit hash.`)
  }
  return commit
}
