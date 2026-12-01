import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const FULL_COMMIT_PATTERN = /^[0-9a-f]{40}$/
const SOURCE_ROOT = fileURLToPath(new URL('../../../', import.meta.url))

// HEAD of the checkout whose top level is this source tree; null for an archive, even one unpacked inside another repo.
function readOwnCheckoutCommit() {
  try {
    const [prefix, head] = execFileSync('git', ['rev-parse', '--show-prefix', 'HEAD'], {
      cwd: SOURCE_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).split('\n')
    return prefix === '' ? head : null
  } catch {
    return null
  }
}

// Pin official skill installs to the full build commit so installed and bundled skills agree on every channel.
export function resolveBuildSourceCommit() {
  // Why: release source archives have no checkout; ORCA_BUILD_COMMIT is not reused, packaging sets it to short hashes.
  const archiveCommit = process.env.ORCA_BUILD_SOURCE_COMMIT
  if (archiveCommit !== undefined) {
    const commit = archiveCommit.trim()
    if (!FULL_COMMIT_PATTERN.test(commit)) {
      throw new Error(`ORCA_BUILD_SOURCE_COMMIT is "${archiveCommit}", not a full commit hash.`)
    }
    const checkoutCommit = readOwnCheckoutCommit()
    if (checkoutCommit && checkoutCommit !== commit) {
      throw new Error(
        `ORCA_BUILD_SOURCE_COMMIT is ${commit}, but this checkout is at ${checkoutCommit}. Unset it to build from the checkout.`
      )
    }
    return commit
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
