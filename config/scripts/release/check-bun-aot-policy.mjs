import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import {
  BUN_AOT_POLICY_MAX_BYTES,
  BUN_AOT_ROLLOUT_PLATFORMS,
  parseBunAotRolloutPolicy,
  parseBunAotStagedHelperPolicy,
  resolveBunAotEffectiveRolloutPercent
} from '../../../src/shared/runtime/bun-aot-rollout-policy.ts'

// Apps up to 1.4.319 read the unversioned files; later ones read v2.
export const BUN_AOT_POLICY_CHANNELS = ['next', 'stable', 'v2/next', 'v2/stable']

// Helpers with a switch of their own, read by apps after 1.4.320.
export const BUN_AOT_STAGED_HELPER_CHANNELS = ['staged-helpers/next', 'staged-helpers/stable']

// Every app that reads these names has the slow daemon.
const SLOW_DAEMON_HELPERS = ['macos-daemon', 'terminal-daemon']

// 1.4.323 reads v2 and has a slower daemon; 1.4.324 reads v3 and restarts a crashed daemon on Bun, so its
// terminals can be lost again and again.
const RETIRED_DAEMON_HELPER = /-daemon-v[23]$/

// 1.4.325 reads it on every Mac and lacks a ready Node copy to fall back to, so it is for opted-in people only.
const OPTED_IN_ONLY_HELPER = 'macos-daemon-v4'

function namedHelpers(raw) {
  try {
    return Object.keys(JSON.parse(raw)?.helpers ?? {})
  } catch {
    return []
  }
}

function platformsEqual(left, right) {
  for (const platform of BUN_AOT_ROLLOUT_PLATFORMS) {
    if (left?.[platform] !== right?.[platform]) {
      return false
    }
  }
  return true
}

function policyBehaviorEqual(left, right) {
  return (
    isDeepStrictEqual(left.helpers, right.helpers) &&
    (left.killSwitch === true) === (right.killSwitch === true) &&
    left.rolloutPercent === right.rolloutPercent &&
    platformsEqual(left.platforms, right.platforms)
  )
}

/**
 * Ensures committed policy files parse cleanly and any behavioral change strictly increments
 * `revision`, matching `ReleaseAssetPolicyLiveUpdater`'s monotonicity rule.
 */
export function validateBunAotPolicyChange({ channel, baseRaw, candidateRaw }) {
  const relPath = `config/bun-aot-policy/${channel}.json`
  if (candidateRaw === null) {
    throw new Error(`Missing required Bun AOT policy file: ${relPath}`)
  }
  if (Buffer.byteLength(candidateRaw, 'utf8') > BUN_AOT_POLICY_MAX_BYTES) {
    throw new Error(`${relPath} exceeds ${BUN_AOT_POLICY_MAX_BYTES} byte policy limit`)
  }
  const isStagedHelpers = channel.startsWith('staged-helpers/')
  const parse = isStagedHelpers ? parseBunAotStagedHelperPolicy : parseBunAotRolloutPolicy
  for (const helper of isStagedHelpers ? namedHelpers(candidateRaw) : []) {
    if (RETIRED_DAEMON_HELPER.test(helper)) {
      throw new Error(
        `${relPath} must not mention ${helper}: it is retired for good, because the release that reads it lacks later daemon fixes. Use the newest *-daemon-v* name.`
      )
    }
  }
  const candidateParsed = parse(candidateRaw)
  if (!candidateParsed.ok) {
    throw new Error(`${relPath} is invalid: ${candidateParsed.error}`)
  }
  // Apps skip unknown names here, so a typo would silently leave a helper where it was.
  if (isStagedHelpers && !isDeepStrictEqual(candidateParsed.policy, JSON.parse(candidateRaw))) {
    throw new Error(`${relPath} has a helper or field that apps would ignore`)
  }
  for (const helper of isStagedHelpers ? SLOW_DAEMON_HELPERS : []) {
    const entry = candidateParsed.policy.helpers[helper]
    if (entry && entry.killSwitch !== true) {
      throw new Error(
        `${relPath} must keep ${helper} killed: the apps that read it have the slow Bun daemon. Give a fixed build a new helper name.`
      )
    }
  }
  if (isStagedHelpers && candidateParsed.policy.helpers[OPTED_IN_ONLY_HELPER]?.rolloutPercent > 0) {
    throw new Error(
      `${relPath} must keep ${OPTED_IN_ONLY_HELPER} at 0. Ramp macos-daemon-v5 (Apple silicon) or macos-daemon-v5-x64 (Intel).`
    )
  }
  if (!isStagedHelpers && !channel.startsWith('v2/')) {
    if (candidateParsed.policy.platforms?.['darwin-pre-14.6'] !== undefined) {
      throw new Error(`${relPath} is read by apps that reject the darwin-pre-14.6 platform`)
    }
    if (resolveBunAotEffectiveRolloutPercent(candidateParsed.policy, 'darwin') !== 0) {
      throw new Error(
        `${relPath} must keep darwin at 0: the apps that read it cannot load chats on older macOS (#78037). Ramp macOS in config/bun-aot-policy/v2/.`
      )
    }
  }
  if (baseRaw === null) {
    return candidateParsed.policy
  }
  const baseParsed = parse(baseRaw)
  if (!baseParsed.ok) {
    throw new Error(`Base ${relPath} is invalid: ${baseParsed.error}`)
  }
  const base = baseParsed.policy
  const candidate = candidateParsed.policy
  if (candidate.revision < base.revision) {
    throw new Error(
      `${relPath} regressed revision (${base.revision} -> ${candidate.revision}); revision must never decrease.`
    )
  }
  if (!policyBehaviorEqual(base, candidate) && candidate.revision <= base.revision) {
    throw new Error(
      `${relPath} changed rollout/kill-switch behavior without incrementing revision (base=${base.revision}, current=${candidate.revision}); running apps ignore policies whose revision is <= their cached revision.`
    )
  }
  return candidate
}

function readBaseFileAtRef(repoRoot, diffBase, relPath) {
  const listed = execFileSync('git', ['ls-tree', '--name-only', diffBase, '--', relPath], {
    cwd: repoRoot,
    encoding: 'utf8'
  }).trim()
  if (!listed) {
    return null
  }
  return execFileSync('git', ['show', `${diffBase}:${relPath}`], {
    cwd: repoRoot,
    encoding: 'utf8'
  })
}

export function checkBunAotPolicyFiles(repoRoot, diffBase) {
  if (diffBase) {
    const verify = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${diffBase}^{commit}`], {
      cwd: repoRoot,
      stdio: 'ignore'
    })
    if (verify.status !== 0) {
      throw new Error(`Invalid diff base commit: ${diffBase}`)
    }
  }
  for (const channel of [...BUN_AOT_POLICY_CHANNELS, ...BUN_AOT_STAGED_HELPER_CHANNELS]) {
    const relPath = `config/bun-aot-policy/${channel}.json`
    const fullPath = join(repoRoot, relPath)
    let stats = null
    try {
      stats = lstatSync(fullPath)
    } catch {
      stats = null
    }
    if (stats && !stats.isFile()) {
      throw new Error(`${relPath} must be a regular file (symlinks are not permitted).`)
    }
    const candidateRaw = stats ? readFileSync(fullPath, 'utf8') : null
    const baseRaw = diffBase ? readBaseFileAtRef(repoRoot, diffBase, relPath) : null
    validateBunAotPolicyChange({ channel, baseRaw, candidateRaw })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const diffBase = process.argv[2] || null
  checkBunAotPolicyFiles(process.cwd(), diffBase)
  console.log('[check-bun-aot-policy] OK — next and stable policy files valid')
}
