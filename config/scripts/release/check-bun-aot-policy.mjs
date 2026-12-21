import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  BUN_AOT_POLICY_MAX_BYTES,
  parseBunAotRolloutPolicy
} from '../../../src/shared/runtime/bun-aot-rollout-policy.ts'

export const BUN_AOT_POLICY_CHANNELS = ['next', 'stable']

function platformsEqual(left, right) {
  for (const platform of ['darwin', 'linux', 'win32']) {
    if (left?.[platform] !== right?.[platform]) {
      return false
    }
  }
  return true
}

function policyBehaviorEqual(left, right) {
  return (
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
  const candidateParsed = parseBunAotRolloutPolicy(candidateRaw)
  if (!candidateParsed.ok) {
    throw new Error(`${relPath} is invalid: ${candidateParsed.error}`)
  }
  if (baseRaw === null) {
    return candidateParsed.policy
  }
  const baseParsed = parseBunAotRolloutPolicy(baseRaw)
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
  for (const channel of BUN_AOT_POLICY_CHANNELS) {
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
