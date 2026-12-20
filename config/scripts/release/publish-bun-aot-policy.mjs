#!/usr/bin/env node
// Builds, validates, and publishes `bun-aot-policy.json` to `bun-aot-policy-{stable,next}` as a
// non-latest prerelease (run via `.github/workflows/bun-aot-policy-publish.yml` so release-policy
// accepts the bot-authored prerelease).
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

function parsePercent(flag, raw) {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    throw new Error(`${flag} must be an integer between 0 and 100 (got ${JSON.stringify(raw)})`)
  }
  return value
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
  let target = 'main'

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`)
      }
      i += 1
      return argv[i]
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
  return { channel, tag, target, policy, publish }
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

const REVISION_NOTE_RE = /<!--\s*bun-aot-policy-revision:\s*(\d+)\s*-->/

function buildReleaseNotes(revision) {
  return [
    'Managed by .github/workflows/bun-aot-policy-publish.yml. Running apps download this file; it is not an app release.',
    `<!-- bun-aot-policy-revision: ${String(revision)} -->`
  ].join('\n')
}

function readReleaseBodyRevision(gh, repo, tag) {
  const result = gh(['release', 'view', tag, '--repo', repo, '--json', 'body', '--jq', '.body'])
  if (result.status !== 0) {
    return null
  }
  const match = REVISION_NOTE_RE.exec(result.stdout)
  return match ? Number(match[1]) : null
}

function inspectPublishedPolicy(gh, repo, tag) {
  const args = ['release', 'download', tag, '--repo', repo, '-p', BUN_AOT_POLICY_ASSET, '-O', '-']
  const result = gh(args)
  if (result.status === 0) {
    const parsed = JSON.parse(result.stdout)
    return { releaseExists: true, publishedRevision: parsed.revision ?? null }
  }
  if (/release not found/i.test(result.stderr)) {
    return { releaseExists: false, publishedRevision: null }
  }
  // Recover cleanly if a prior `--clobber` upload failed after deleting the old asset.
  if (/no assets (?:match|to download)/i.test(result.stderr)) {
    return { releaseExists: true, publishedRevision: readReleaseBodyRevision(gh, repo, tag) }
  }
  throw new Error(`gh ${args.join(' ')} failed: ${result.stderr.trim()}`)
}

export function publishBunAotPolicy({
  channel,
  policy,
  target = 'main',
  repo = RELEASE_REPO,
  gh = runGh
}) {
  if (!Number.isSafeInteger(policy.revision) || policy.revision < 1) {
    throw new Error(`revision must be a positive safe integer (got ${String(policy.revision)})`)
  }
  const tag = bunAotPolicyTag(channel)
  const { releaseExists, publishedRevision } = inspectPublishedPolicy(gh, repo, tag)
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
      ghOrThrow(gh, ['release', 'upload', tag, filePath, '--repo', repo, '--clobber'])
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
  const { channel, tag, target, policy, publish } = parsePolicyArgs(process.argv.slice(2))
  const payload = `${JSON.stringify(policy, null, 2)}\n`

  if (!publish) {
    console.log(`[dry-run] repo=${RELEASE_REPO} tag=${tag} asset=${BUN_AOT_POLICY_ASSET}`)
    process.stdout.write(payload)
    return
  }

  const published = publishBunAotPolicy({ channel, policy, target })
  console.log(
    `Published ${BUN_AOT_POLICY_ASSET} (revision ${String(published.revision)}) to https://github.com/${RELEASE_REPO}/releases/download/${published.tag}/${BUN_AOT_POLICY_ASSET}`
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
