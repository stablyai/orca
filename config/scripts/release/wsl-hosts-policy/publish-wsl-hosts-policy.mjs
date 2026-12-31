// Publish a reviewed WSL hosts policy where running apps download it; runs on Bun for the app's own parser.
// Usage: dry-run|publish <policy> stable|next|both <revision>.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseWslHostsPolicy } from '../../../../src/shared/remote-runtime/wsl-hosts/wsl-hosts-policy.ts'
import { WSL_HOSTS_POLICY_TAGS } from '../versioning/release-tag-patterns.mjs'

const POLICIES_DIR = join(import.meta.dirname, '../../..', 'wsl-hosts-policy')
const POLICY_NAMES = ['bridge-online', 'bridge-online-now', 'block', 'undo']
const ASSET = 'wsl-hosts-policy.json'
const DAY_MS = 24 * 60 * 60 * 1000
const PUBLIC_CHECK_ATTEMPTS = 24
const PUBLIC_CHECK_WAIT_MS = 5_000

/** YYYYMMDD and two digits. Apps never take a lower revision again, so a typo must not get out. */
function parseRevision(input, now = Date.now()) {
  const [, year, month, day] = /^([0-9]{4})([0-9]{2})([0-9]{2})[0-9]{2}$/.exec(input) ?? []
  const date = `${year}-${month}-${day}`
  const at = Date.parse(`${date}T00:00:00Z`)
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== date) {
    throw new Error(
      `revision must be a date and two digits, like 2026123001, got ${JSON.stringify(input)}`
    )
  }
  if (at > now + DAY_MS) {
    throw new Error(`revision ${input} is more than one day in the future`)
  }
  return Number(input)
}

/** The text apps will download, accepted by their own parser with every field kept. */
export function buildWslHostsPolicy(name, revisionInput) {
  if (!POLICY_NAMES.includes(name)) {
    throw new Error(`unknown policy ${name}`)
  }
  const revision = parseRevision(revisionInput)
  const { version, ...rest } = JSON.parse(readFileSync(join(POLICIES_DIR, `${name}.json`), 'utf8'))
  const policy = { version, revision, ...rest }
  const text = `${JSON.stringify(policy, null, 2)}\n`
  const parsed = parseWslHostsPolicy(text)
  if (!parsed.ok) {
    throw new Error(`the app would reject this policy: ${parsed.error}`)
  }
  // The parser drops a field it can't read instead of failing.
  for (const [field, value] of Object.entries(policy)) {
    if (parsed.policy[field] !== value) {
      throw new Error(`the app would ignore ${field}`)
    }
  }
  return { text, revision }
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

const releaseTitle = (channel, revision) => `WSL hosts policy (${channel}), revision ${revision}`

/**
 * The highest revision this channel's release has carried, or null without a release. The title
 * names it, so a new publish can replace a missing or unreadable file.
 */
function publishedRevision(gh, repo, tag) {
  const args = ['release', 'view', tag, '--repo', repo, '--json', 'name,assets']
  const result = gh(args)
  if (result.status !== 0) {
    if (/release not found/i.test(result.stderr)) {
      return null
    }
    throw new Error(`gh ${args.join(' ')} failed: ${result.stderr.trim()}`)
  }
  const release = JSON.parse(result.stdout)
  const revisions = [Number(/, revision ([0-9]+)$/.exec(release.name)?.[1])]
  if (release.assets.some((asset) => asset.name === ASSET)) {
    const file = gh(['release', 'download', tag, '--repo', repo, '-p', ASSET, '-O', '-'])
    const parsed = parseWslHostsPolicy(file.stdout)
    if (file.status === 0 && parsed.ok) {
      revisions.push(parsed.policy.revision)
    } else {
      console.log(`::warning::${tag} has a file apps can't read; using the revision in its title`)
    }
  }
  const known = revisions.filter(Number.isSafeInteger)
  if (known.length === 0) {
    throw new Error(`${tag} names no revision, neither in its title nor in a file`)
  }
  return Math.max(...known)
}

/** Checks every channel before changing one. Prereleases never become Latest, which the updater follows. */
export function publishWslHostsPolicy({
  repo,
  channels,
  text,
  revision,
  target,
  dryRun,
  gh = runGh
}) {
  const releases = channels.map((channel) => {
    const tag = WSL_HOSTS_POLICY_TAGS[channel]
    const published = publishedRevision(gh, repo, tag)
    if (published !== null && revision <= published) {
      throw new Error(`revision ${revision} is not higher than ${published} on ${tag}`)
    }
    return { channel, tag, published }
  })
  if (dryRun) {
    return releases
  }
  const file = join(mkdtempSync(join(tmpdir(), 'wsl-hosts-policy-')), ASSET)
  writeFileSync(file, text)
  for (const { channel, tag, published } of releases) {
    const title = releaseTitle(channel, revision)
    if (published === null) {
      ghOrThrow(gh, [
        'release',
        'create',
        tag,
        file,
        '--repo',
        repo,
        '--target',
        target,
        '--prerelease',
        '--latest=false',
        '--title',
        title,
        '--notes',
        'WSL hosts policy for Orca on Windows. Running apps download this file; it is not an app release.'
      ])
    } else {
      ghOrThrow(gh, ['release', 'edit', tag, '--repo', repo, '--title', title])
      // Mid-upload the address is missing for a moment; apps then keep the policy they have.
      ghOrThrow(gh, ['release', 'upload', tag, file, '--repo', repo, '--clobber'])
      // A run cancelled while it created the release leaves a draft, which apps can't download.
      ghOrThrow(gh, [
        'release',
        'edit',
        tag,
        '--repo',
        repo,
        '--draft=false',
        '--prerelease',
        '--latest=false'
      ])
    }
  }
  return releases
}

/** Reads the address apps use, without a login, until it serves exactly `text`. */
async function waitForPublicPolicy(repo, tag, text) {
  const url = `https://github.com/${repo}/releases/download/${tag}/${ASSET}`
  let last = ''
  for (let attempt = 1; attempt <= PUBLIC_CHECK_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) })
      const body = await response.text()
      if (response.ok && body === text) {
        return url
      }
      last = `HTTP ${response.status}, ${response.ok ? 'an older policy' : 'no policy'}`
    } catch (error) {
      last = String(error)
    }
    await delay(PUBLIC_CHECK_WAIT_MS)
  }
  throw new Error(`published, but ${url} does not serve the policy yet: ${last}`)
}

function requireEnv(name) {
  const value = process.env[name]
  if (!value) {
    throw new Error(`${name} is not set`)
  }
  return value
}

async function main([action, name, channel, revisionInput]) {
  if (action !== 'dry-run' && action !== 'publish') {
    throw new Error('usage: dry-run|publish <policy> stable|next|both <revision>')
  }
  const channels = channel === 'both' ? ['next', 'stable'] : [channel]
  if (!channels.every((entry) => Object.hasOwn(WSL_HOSTS_POLICY_TAGS, entry))) {
    throw new Error(`unknown channel ${channel}`)
  }
  const { text, revision } = buildWslHostsPolicy(name, revisionInput ?? '')
  const repo = requireEnv('GITHUB_REPOSITORY')
  const target = requireEnv('GITHUB_SHA')
  const dryRun = action === 'dry-run'
  console.log(`${name}:\n${text}`)
  const releases = publishWslHostsPolicy({ repo, channels, text, revision, target, dryRun })
  for (const { tag, published } of releases) {
    const before = published === null ? 'nothing published before' : `revision ${published} before`
    console.log(
      dryRun
        ? `Dry run, nothing changed: revision ${revision} can go to ${tag} (${before}).`
        : `Published revision ${revision} to ${tag} (${before}); ${await waitForPublicPolicy(repo, tag, text)} serves it.`
    )
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
