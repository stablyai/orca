#!/usr/bin/env node
// Builds, validates, and publishes `bun-aot-policy.json` to `bun-aot-policy-{stable,next}` as a
// non-latest prerelease. Run via `.github/workflows/bun-aot-policy-publish.yml` so per-channel
// concurrency serializes updates and `release-policy` accepts the bot-authored prerelease.
//
// Usage examples:
//   Dry run (prints validated JSON):
//     node config/scripts/release/publish-bun-aot-policy.mjs --channel stable --revision 1 --rollout 10
//   Dispatch authorized publish via GitHub Actions:
//     gh workflow run bun-aot-policy-publish.yml --ref main -f channel=stable -f revision=1 -f rollout_percent=10

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { bunAotPolicyTag } from './versioning/release-tag-patterns.mjs'

const RELEASE_REPO = 'stablyai/orca'
export const BUN_AOT_POLICY_ASSET = 'bun-aot-policy.json'
const REVISION_NOTE_RE = /<!--\s*bun-aot-policy-revision:\s*(\d+)\s*-->/
const ALLOWED_TOP_LEVEL_KEYS = new Set(['revision', 'killSwitch', 'rolloutPercent', 'platforms'])
const ALLOWED_PLATFORMS = new Set(['darwin', 'linux', 'win32'])

function isPercentInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
}

function parsePercent(flag, raw) {
  const value = Number(raw)
  if (!isPercentInteger(value)) {
    throw new Error(`${flag} must be an integer between 0 and 100 (got ${JSON.stringify(raw)})`)
  }
  return value
}

export function validateBunAotPolicy(policy) {
  if (typeof policy !== 'object' || policy === null || Array.isArray(policy)) {
    throw new Error('Policy must be a plain object')
  }
  for (const key of Object.keys(policy)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      throw new Error(`Unknown policy field: ${key}`)
    }
  }
  if (!Number.isSafeInteger(policy.revision) || policy.revision < 1) {
    throw new Error(`revision must be a positive safe integer (got ${String(policy.revision)})`)
  }
  if (policy.killSwitch !== undefined && typeof policy.killSwitch !== 'boolean') {
    throw new Error('killSwitch must be a boolean')
  }
  if (policy.rolloutPercent !== undefined && !isPercentInteger(policy.rolloutPercent)) {
    throw new Error('rolloutPercent must be an integer between 0 and 100')
  }
  if (policy.platforms !== undefined) {
    if (
      typeof policy.platforms !== 'object' ||
      policy.platforms === null ||
      Array.isArray(policy.platforms)
    ) {
      throw new Error('platforms must be an object')
    }
    for (const [platform, value] of Object.entries(policy.platforms)) {
      if (!ALLOWED_PLATFORMS.has(platform)) {
        throw new Error(`Unsupported platform key: ${platform}`)
      }
      if (!isPercentInteger(value)) {
        throw new Error(`platforms.${platform} must be an integer between 0 and 100`)
      }
    }
  }
}

export function parsePolicyArgs(argv) {
  let channel = 'stable'
  let revision = null
  let rolloutPercent
  let darwin
  let win32
  let linux
  let killSwitch = false
  let publish = false
  let confirmUnserialized = false
  let target = 'main'

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`)
      }
      const value = argv[i + 1]
      if (value.trim() === '' || value.startsWith('-')) {
        throw new Error(`Missing or invalid value for ${arg} (got ${JSON.stringify(value)})`)
      }
      i += 1
      return value
    }
    if (arg === '--channel') {
      channel = next()
    } else if (arg === '--revision') {
      revision = Number(next())
    } else if (arg === '--rollout') {
      rolloutPercent = parsePercent('--rollout', next())
    } else if (arg === '--darwin') {
      darwin = parsePercent('--darwin', next())
    } else if (arg === '--win32') {
      win32 = parsePercent('--win32', next())
    } else if (arg === '--linux') {
      linux = parsePercent('--linux', next())
    } else if (arg === '--target') {
      target = next()
    } else if (arg === '--kill-switch') {
      killSwitch = true
    } else if (arg === '--publish') {
      publish = true
    } else if (arg === '--confirm-unserialized') {
      confirmUnserialized = true
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: publish-bun-aot-policy.mjs --channel stable|next --revision <n> [--rollout 0-100] [--darwin 0-100] [--win32 0-100] [--linux 0-100] [--kill-switch] [--target <ref>] [--publish]'
      )
      process.exit(0)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  const tag = bunAotPolicyTag(channel)
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error(`--revision must be a positive safe integer (got ${JSON.stringify(revision)})`)
  }
  const platforms = {
    ...(darwin !== undefined ? { darwin } : {}),
    ...(win32 !== undefined ? { win32 } : {}),
    ...(linux !== undefined ? { linux } : {})
  }
  const policy = {
    revision,
    ...(killSwitch ? { killSwitch: true } : {}),
    ...(rolloutPercent !== undefined ? { rolloutPercent } : {}),
    ...(Object.keys(platforms).length > 0 ? { platforms } : {})
  }
  validateBunAotPolicy(policy)
  return { channel, tag, target, policy, publish, confirmUnserialized }
}

function runGh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8' })
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function ghOrThrow(gh, args) {
  const result = gh(args)
  if (result.status !== 0) {
    throw new Error(`gh ${args.join(' ')} failed: ${result.stderr.trim()}`)
  }
  return result.stdout
}

function buildReleaseNotes(revision) {
  return [
    'Managed by .github/workflows/bun-aot-policy-publish.yml. Running apps download this file; it is not an app release.',
    `<!-- bun-aot-policy-revision: ${String(revision)} -->`
  ].join('\n')
}

function parseBodyRevision(body) {
  if (typeof body !== 'string') {
    return null
  }
  const match = REVISION_NOTE_RE.exec(body)
  if (!match) {
    return null
  }
  const parsed = Number(match[1])
  return Number.isSafeInteger(parsed) ? parsed : null
}

function inspectPublishedPolicy(gh, repo, tag) {
  const viewArgs = ['release', 'view', tag, '--repo', repo, '--json', 'assets,body']
  const view = gh(viewArgs)
  if (view.status !== 0) {
    if (/release not found/i.test(view.stderr)) {
      return { releaseExists: false, publishedRevision: null }
    }
    throw new Error(`gh ${viewArgs.join(' ')} failed: ${view.stderr.trim()}`)
  }
  const release = JSON.parse(view.stdout)
  const assets = Array.isArray(release.assets) ? release.assets : []
  const asset = assets.find((entry) => entry?.name === BUN_AOT_POLICY_ASSET)
  // Missing asset or incomplete `starter` upload: fall back to the saved revision marker in notes.
  if (!asset || (asset.state !== undefined && asset.state !== 'uploaded')) {
    return {
      releaseExists: true,
      hasUploadedAsset: false,
      hasAnyAsset: Boolean(asset),
      publishedRevision: parseBodyRevision(release.body),
      previousPayload: null
    }
  }
  const downloadArgs = [
    'release',
    'download',
    tag,
    '--repo',
    repo,
    '-p',
    BUN_AOT_POLICY_ASSET,
    '-O',
    '-'
  ]
  const download = gh(downloadArgs)
  if (download.status !== 0) {
    throw new Error(`gh ${downloadArgs.join(' ')} failed: ${download.stderr.trim()}`)
  }
  const parsed = JSON.parse(download.stdout)
  const assetRevision = Number.isSafeInteger(parsed.revision) ? parsed.revision : null
  const noteRevision = parseBodyRevision(release.body)
  const publishedRevision =
    assetRevision !== null && noteRevision !== null
      ? Math.max(assetRevision, noteRevision)
      : (assetRevision ?? noteRevision)
  return {
    releaseExists: true,
    hasUploadedAsset: true,
    hasAnyAsset: true,
    publishedRevision,
    previousPayload: download.stdout
  }
}

export function publishBunAotPolicy({
  channel,
  policy,
  target = 'main',
  repo = RELEASE_REPO,
  gh = runGh
}) {
  validateBunAotPolicy(policy)
  const tag = bunAotPolicyTag(channel)
  const { releaseExists, publishedRevision, previousPayload } = inspectPublishedPolicy(
    gh,
    repo,
    tag
  )
  if (releaseExists) {
    if (typeof publishedRevision !== 'number' || !Number.isSafeInteger(publishedRevision)) {
      throw new Error(
        `Existing release ${tag} has no readable revision in its asset or release notes; aborting to avoid non-monotonic replacement`
      )
    }
    if (policy.revision <= publishedRevision) {
      throw new Error(
        `revision ${String(policy.revision)} is not higher than the published revision ${String(publishedRevision)} on ${tag}`
      )
    }
  }

  const payload = `${JSON.stringify(policy, null, 2)}\n`
  const workDir = mkdtempSync(join(tmpdir(), 'orca-bun-aot-policy-'))
  try {
    const filePath = join(workDir, BUN_AOT_POLICY_ASSET)
    writeFileSync(filePath, payload, 'utf8')
    if (!releaseExists) {
      ghOrThrow(gh, [
        'release',
        'create',
        tag,
        filePath,
        '--repo',
        repo,
        '--target',
        target,
        '--prerelease',
        '--latest=false',
        '--title',
        `Bun AOT runtime rollout policy (${channel})`,
        '--notes',
        buildReleaseNotes(policy.revision)
      ])
    } else {
      // Persist at least the existing asset's revision in notes BEFORE `--clobber` deletes it,
      // so an interrupted upload cannot lose monotonicity on recovery.
      ghOrThrow(gh, [
        'release',
        'edit',
        tag,
        '--repo',
        repo,
        '--notes',
        buildReleaseNotes(publishedRevision)
      ])
      try {
        ghOrThrow(gh, ['release', 'upload', tag, filePath, '--repo', repo, '--clobber'])
      } catch (uploadError) {
        // Re-inspect remote state before deciding recovery: an ambiguous disconnect after GitHub
        // accepted the upload must NOT overwrite the newly published policy with the old payload.
        const rechecked = (() => {
          try {
            return inspectPublishedPolicy(gh, repo, tag)
          } catch {
            return null
          }
        })()
        if (rechecked?.hasUploadedAsset && rechecked.publishedRevision === policy.revision) {
          ghOrThrow(gh, [
            'release',
            'edit',
            tag,
            '--repo',
            repo,
            '--draft=false',
            '--prerelease',
            '--latest=false',
            '--notes',
            buildReleaseNotes(policy.revision)
          ])
          return { tag, revision: policy.revision }
        }
        if (
          rechecked &&
          !rechecked.hasAnyAsset &&
          typeof previousPayload === 'string' &&
          previousPayload.length > 0
        ) {
          // Upload WITHOUT `--clobber` so a late-completing replacement upload can NEVER be overwritten.
          const backupPath = join(workDir, BUN_AOT_POLICY_ASSET)
          writeFileSync(backupPath, previousPayload, 'utf8')
          gh(['release', 'upload', tag, backupPath, '--repo', repo])
        }
        if (rechecked && !rechecked.hasUploadedAsset) {
          // Reserve the attempted revision in notes so an unresolved upload can never be reused.
          gh([
            'release',
            'edit',
            tag,
            '--repo',
            repo,
            '--notes',
            buildReleaseNotes(Math.max(publishedRevision, policy.revision))
          ])
        }
        throw uploadError
      }
      // Also clear any draft state left behind by an interrupted `gh release create`.
      ghOrThrow(gh, [
        'release',
        'edit',
        tag,
        '--repo',
        repo,
        '--draft=false',
        '--prerelease',
        '--latest=false',
        '--notes',
        buildReleaseNotes(policy.revision)
      ])
    }
    return { tag, revision: policy.revision }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

function main() {
  const { channel, tag, target, policy, publish, confirmUnserialized } = parsePolicyArgs(
    process.argv.slice(2)
  )
  const payload = `${JSON.stringify(policy, null, 2)}\n`

  if (!publish) {
    console.log(`[dry-run] repo=${RELEASE_REPO} tag=${tag} asset=${BUN_AOT_POLICY_ASSET}`)
    process.stdout.write(payload)
    return
  }
  if (process.env.GITHUB_ACTIONS !== 'true' && !confirmUnserialized) {
    throw new Error(
      'Publish through .github/workflows/bun-aot-policy-publish.yml so per-channel updates are serialized (or pass --confirm-unserialized to override).'
    )
  }

  const published = publishBunAotPolicy({ channel, policy, target })
  console.log(
    `Published ${BUN_AOT_POLICY_ASSET} (revision ${String(published.revision)}) to https://github.com/${RELEASE_REPO}/releases/download/${published.tag}/${BUN_AOT_POLICY_ASSET}`
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
