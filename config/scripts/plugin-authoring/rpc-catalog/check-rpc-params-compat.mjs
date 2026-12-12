// Fail when a change makes the host reject RPC params that already-shipped clients still send.
// Usage: node check-rpc-params-compat.mjs [base-ref] [--release=<ref,...>|--release=latest|--release=none]
//   base-ref   default: PR base, ORCA_CODE_QUALITY_BASE, origin/main, main
//   --release  the releases clients still run; default: the newest local tag of each client family (desktop,
//              Android, iOS). `latest` asks the remote instead and fetches those tags, for shallow CI checkouts.
// A finding fails only with a counterexample payload that base's parser accepts and head's rejects, and only if a
// release host also accepts it (unreleased shapes have no clients yet). Acknowledge an intended break with a
// commit trailer in base..HEAD: `Rpc-Params-Break: <method> <reason>`.
import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { resolveComparisonBase } from '../../preflight/changed-checks/check-changed-code-quality.mjs'
import { selectLatestStableReleaseTag } from '../../release/versioning/stable-release-tags.mjs'
import { REPO_ROOT, registryExistsAt } from './rpc-registry-bundle.mjs'
import { loadRpcParamsContract } from './rpc-params-wire-schemas.mjs'
import { judgeParamsCompatibility } from './rpc-params-witness.mjs'

const git = (args) =>
  execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true }).trim()

function parseArgs(argv) {
  const options = { base: undefined, release: undefined }
  for (const argument of argv) {
    if (argument.startsWith('--release=')) {
      options.release = argument.slice('--release='.length)
    } else if (!argument.startsWith('--')) {
      options.base = argument
    } else {
      throw new Error(`Unknown option ${argument}`)
    }
  }
  return options
}

// Desktop and each phone app ship on their own cadence; phones send params built from their own bundled contract.
// Android tags follow mobile/scripts/prepare-android-release.mjs (`mobile-android-v` is the retired app).
const CLIENT_FAMILIES = [
  { name: 'desktop', prefix: 'v' },
  { name: 'android', prefix: 'android-v' },
  { name: 'ios', prefix: 'mobile-ios-v' }
]

function newestPerFamily(tags) {
  return CLIENT_FAMILIES.map(({ prefix }) =>
    selectLatestStableReleaseTag(
      tags.filter((tag) => tag.startsWith(prefix)).map((tag) => `v${tag.slice(prefix.length)}`)
    )
  )
    .map((version, index) => version && `${CLIENT_FAMILIES[index].prefix}${version.slice(1)}`)
    .filter(Boolean)
}

function resolveReleases(requested) {
  if (requested === 'none') {
    return []
  }
  if (requested && requested !== 'latest') {
    return requested.split(',').filter(Boolean)
  }
  if (requested !== 'latest') {
    return newestPerFamily(git(['tag', '--list']).split('\n'))
  }
  // A fork's origin carries stale tags; releases are cut on the canonical repository.
  const remoteName = git(['remote']).split('\n').includes('upstream') ? 'upstream' : 'origin'
  const remote = newestPerFamily(
    git(['ls-remote', '--tags', '--refs', remoteName])
      .split('\n')
      .map((line) => line.split('refs/tags/')[1])
      .filter(Boolean)
  )
  for (const tag of remote) {
    if (!git(['tag', '--list', tag])) {
      git([
        'fetch',
        '--quiet',
        '--no-tags',
        '--depth=1',
        remoteName,
        `refs/tags/${tag}:refs/tags/${tag}`
      ])
    }
  }
  return remote
}

// A release that predates the registry is named and skipped. One that has a registry but fails to load fails the
// check: dropping it would let another release's rejection pass a break this one's clients still send.
async function loadReleaseContracts(refs) {
  const contracts = []
  for (const ref of refs) {
    if (!registryExistsAt(ref)) {
      console.log(
        `rpc params compat: ${ref} predates the RPC method registry; its clients are not covered.`
      )
      continue
    }
    try {
      contracts.push({ ref, ...(await loadRpcParamsContract({ ref })) })
    } catch (error) {
      throw new Error(
        `could not load the params contract of release ${ref}, so its clients cannot be checked: ${String(error.message).split('\n')[0]}`
      )
    }
  }
  return contracts
}

// `unfold` joins a trailer's continuation lines, so each line is one whole `<method> <reason>` value.
function acknowledgedMethods(baseRef) {
  const acknowledged = new Set()
  const values = git([
    'log',
    '--format=%(trailers:key=Rpc-Params-Break,valueonly,unfold)',
    `${baseRef}..HEAD`
  ])
  for (const value of values.split('\n').map((line) => line.trim())) {
    const match = /^(\S+)\s+\S/.exec(value)
    if (match) {
      acknowledged.add(match[1])
    } else if (value) {
      console.log(`rpc params compat: ignored "Rpc-Params-Break: ${value}" (it needs a reason).`)
    }
  }
  return acknowledged
}

const show = (value) => {
  const text = JSON.stringify(value)
  return text.length > 160 ? `${text.slice(0, 157)}...` : text
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const base = resolveComparisonBase(REPO_ROOT, options.base)
  const shortBase = git(['rev-parse', '--short', base])
  if (!registryExistsAt(base)) {
    console.log(`rpc params compat: ${shortBase} has no RPC method registry; nothing to compare.`)
    return
  }
  const releaseRefs = resolveReleases(options.release)
  const baseContract = await loadRpcParamsContract({ ref: base })
  const headContract = await loadRpcParamsContract()
  const releases = await loadReleaseContracts(releaseRefs)
  const { confirmed, unverified, runtimeOnly } = judgeParamsCompatibility(
    baseContract,
    headContract,
    releases
  )
  const acknowledged = acknowledgedMethods(base)
  const releaseNames = releases.map(({ ref }) => ref).join(', ')
  const against = releases.length > 0 ? `${shortBase} (releases ${releaseNames})` : shortBase
  const all = [
    ...confirmed.map((found) => ({ ...found, label: `${found.path}: ${found.reason}` })),
    ...runtimeOnly.map((found) => ({
      ...found,
      label: 'rejected by a refinement the schema cannot show'
    }))
  ]
  const failing = all.filter(({ shipped, method }) => shipped && !acknowledged.has(method))
  for (const found of all.filter((f) => !failing.includes(f))) {
    const why = acknowledged.has(found.method)
      ? 'acknowledged'
      : `no release in ${releaseNames} accepts it, so no shipped client sends it`
    console.log(`rpc params compat: allowed (${why})  ${found.method}  ${found.label}`)
  }
  for (const found of unverified) {
    console.log(
      `rpc params compat: unverified (${found.why})  ${found.method}  ${found.path}: ${found.reason}`
    )
  }
  if (failing.length === 0) {
    console.log(
      `rpc params compat: ${Object.keys(headContract.schemas).length} methods accept everything ${against} clients send.`
    )
    return
  }
  console.error(
    `✗ ${failing.length} RPC params change(s) reject what clients built from ${against} send:\n`
  )
  for (const { method, label, payload, issue } of failing) {
    console.error(`  ${method}  ${label}`)
    if (payload !== undefined) {
      console.error(`      sent: ${show(payload)}\n      host: invalid_argument (${issue})`)
    }
  }
  console.error(
    '\nKeep the old shape accepted (add fields as optional, widen instead of narrow, keep removed methods\n' +
      'answering), or gate the new shape behind a runtime capability so older clients never send it.\n' +
      'If the break is intended, say why in a commit trailer:  Rpc-Params-Break: <method> <reason>'
  )
  process.exitCode = 1
}

try {
  await main()
} catch (error) {
  console.error(`✗ rpc params compat: ${error.message}`)
  process.exitCode = 1
}
