#!/usr/bin/env node

// NOT WIRED INTO NORMAL RELEASES YET (Part B switch helper).
//
// Part A (current state):
//   Every SignPath-signed Windows release is a "bridge" build: it accepts both
//   ['SignPath Foundation', 'Lovecast Inc. d/b/a Stably AI'] in app-update.yml,
//   reads stable.yml (x64) / stable-arm64.yml (arm64), and publishes byte-identical
//   latest.yml / latest-arm64.yml alongside stable.yml / stable-arm64.yml.
//
// Part B (Azure Artifact Signing switch runbook):
//   1. Cut the chosen final SignPath bridge release `vB` with `release_windows_arm64=true`
//      so BOTH x64 and ARM64 installers on `vB` accept the Azure publisher CN and read
//      `stable*.yml`. Never delete release `vB` or replace its installer / `.blockmap` assets.
//   2. Every post-switch (Azure-signed) release MUST be cut from a `ref` containing this PR;
//      an Azure-signed build cut from an older ref would trust only SignPath and read frozen
//      `latest*.yml` (older than itself), stranding itself forever. Pass `--verify-source-dir .`
//      in the Part B workflow step (or call `assertBridgeClientRef`) to fail fast before signing.
//   3. In the Azure-signed switch PR, wire this script into `.github/workflows/release-cut.yml`
//      behind a workflow input / constant (e.g. `windows_legacy_manifest_bridge_tag: vB`):
//        - Publish the new Azure-signed release's real manifests as `stable.yml` and
//          `stable-arm64.yml`.
//        - Run this script to materialize frozen `latest.yml` and `latest-arm64.yml` whose
//          `version` stays at `vB` and whose `files[].url` and `path` point to `vB`'s
//          SignPath-signed installers via immutable absolute `stablyai/orca` GitHub Release URLs:
//            node config/scripts/release/publication/freeze-windows-legacy-manifests.mjs \
//              --bridge-tag vB --out-dir dist --verify-source-dir .
//          electron-updater resolves manifest URLs with `new URL(url, base)` and honors
//          absolute URLs (including deriving `.blockmap` from the absolute URL).
//        - Update `verify-release-required-assets.mjs`, `windows-arm64-carry-forward.mjs`,
//          and `release-cut.yml`'s rerun-gate to validate `stable*.yml` against the release's
//          own installers and validate `latest*.yml` with `validateFrozenWindowsLegacyManifest`
//          instead of asserting byte-equality with `stable*.yml`.
//
// Result and known pre-bridge boundaries after Part B:
//   - Bridge (`vB`) and newer clients read `stable*.yml` -> download Azure-signed newest -> pass.
//   - Unmanaged pre-bridge clients (v1.1.0+) read `latest*.yml` -> download SignPath-signed `vB`
//     via absolute URL -> pass, then read `stable*.yml` -> Azure-signed newest.
//   - Team-managed pre-bridge clients (`teamAllowsUpdate` when any team update policy is set:
//     `updateChannel`, `updateDelayDays`, `minimumVersion`, `forceUpdates`) only accept an offered
//     version equal to an approved newest tag, so once an Azure release `vX > vB` is newest they
//     hold frozen `vB` (`B != X`). Managed teams must take a bridge release while bridge releases
//     are still the newest (the multi-week rollout before the switch provides this window; any
//     remaining stragglers need a manual reinstall).
//   - Client-driven updates of a paired pre-bridge Windows host may pass `vX` as `expectedVersion`
//     while the host downloads `vB` from frozen `latest*.yml`, causing `installRemoteServerUpdate`
//     to refuse with `remote_update_version_mismatch` and fall back to the host's routine check.
//   - Pre-v1.1.0 clients used the default GitHub provider, which prefixes `download/<tag>/` to
//     manifest paths and cannot follow absolute URLs; any remaining installs need a manual reinstall.
//
// Uses only Node built-ins so workflow jobs without pnpm install can import/run it directly.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  WINDOWS_ARM64_BLOCKMAP_ASSET,
  WINDOWS_ARM64_INSTALLER_ASSET,
  WINDOWS_ARM64_MANIFEST_ASSET,
  WINDOWS_X64_BLOCKMAP_ASSET,
  WINDOWS_X64_INSTALLER_ASSET,
  WINDOWS_X64_MANIFEST_ASSET,
  isValidBase64Sha512,
  parseDesktopVersion,
  parseWindowsUpdateManifest
} from './windows-arm64-manifest.mjs'
import { isDirectInvocation } from '../../tool-invocation/script-entry-detection.mjs'

const API_VERSION = '2022-11-28'
export const CANONICAL_RELEASE_REPO = 'stablyai/orca'
const AZURE_PUBLISHER_CN = 'Lovecast Inc. d/b/a Stably AI'

const LEGACY_WINDOWS_MANIFEST_TARGETS = [
  {
    arch: 'x64',
    manifestAsset: WINDOWS_X64_MANIFEST_ASSET,
    installerAsset: WINDOWS_X64_INSTALLER_ASSET,
    blockmapAsset: WINDOWS_X64_BLOCKMAP_ASSET
  },
  {
    arch: 'arm64',
    manifestAsset: WINDOWS_ARM64_MANIFEST_ASSET,
    installerAsset: WINDOWS_ARM64_INSTALLER_ASSET,
    blockmapAsset: WINDOWS_ARM64_BLOCKMAP_ASSET
  }
]

function assertCanonicalReleaseRepo(repo) {
  if (repo !== CANONICAL_RELEASE_REPO) {
    throw new Error(
      `Frozen legacy manifests must target ${CANONICAL_RELEASE_REPO}, got ${String(repo)}`
    )
  }
}

function normalizeBridgeTag(bridgeTag) {
  const parsed = parseDesktopVersion(bridgeTag)
  if (!parsed) {
    throw new Error(`Invalid bridge release tag: ${String(bridgeTag)}`)
  }
  return parsed
}

/** Fails fast if a Part B switch release is dispatched from a ref predating the bridge client PR. */
export function assertBridgeClientRef(sourceDir) {
  const root = resolve(sourceDir)
  const builderConfigPath = join(root, 'config', 'electron-builder.config.cjs')
  const releaseChannelPath = join(root, 'src', 'shared', 'updater', 'release-channel.ts')
  if (!existsSync(builderConfigPath) || !existsSync(releaseChannelPath)) {
    throw new Error(
      `Cannot verify bridge client ref at ${root}: missing config/electron-builder.config.cjs or src/shared/updater/release-channel.ts`
    )
  }
  const builderConfig = readFileSync(builderConfigPath, 'utf8')
  if (!builderConfig.includes(AZURE_PUBLISHER_CN)) {
    throw new Error(
      `Switch release ref at ${root} does not include '${AZURE_PUBLISHER_CN}' in config/electron-builder.config.cjs; cut from a ref containing the bridge PR.`
    )
  }
  const releaseChannel = readFileSync(releaseChannelPath, 'utf8')
  if (
    !releaseChannel.includes("WINDOWS_X64_UPDATE_CHANNEL = 'stable'") ||
    !releaseChannel.includes("WINDOWS_ARM64_UPDATE_CHANNEL = 'stable-arm64'")
  ) {
    throw new Error(
      `Switch release ref at ${root} does not read stable.yml / stable-arm64.yml in src/shared/updater/release-channel.ts; cut from a ref containing the bridge PR.`
    )
  }
}

export function buildFrozenWindowsInstallerUrl({
  repo = CANONICAL_RELEASE_REPO,
  bridgeTag,
  installerName
}) {
  assertCanonicalReleaseRepo(repo)
  const parsed = normalizeBridgeTag(bridgeTag)
  if (typeof installerName !== 'string' || !installerName.trim() || installerName.includes('/')) {
    throw new Error(`Invalid Windows installer asset name: ${String(installerName)}`)
  }
  return `https://github.com/${CANONICAL_RELEASE_REPO}/releases/download/${encodeURIComponent(parsed.tag)}/${encodeURIComponent(installerName)}`
}

function rewriteManifestUrlLines(manifestText, { expectedInstaller, absoluteUrl }) {
  const eol = manifestText.includes('\r\n') ? '\r\n' : '\n'
  const lines = manifestText.split(/\r?\n/)
  let inFilesSection = false
  let rewroteFileUrl = false
  let rewroteTopPath = false

  const rewritten = lines.map((line) => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      return line
    }
    if (line.length === line.trimStart().length) {
      inFilesSection = /^files:\s*$/.test(line)
      const pathMatch = /^(path:\s*)(.+)$/.exec(line)
      if (pathMatch) {
        const value = pathMatch[2].trim().replace(/^['"]|['"]$/g, '')
        if (value === expectedInstaller || value === absoluteUrl) {
          rewroteTopPath = true
          return `${pathMatch[1]}${absoluteUrl}`
        }
      }
      return line
    }
    if (inFilesSection) {
      const urlMatch = /^(\s*(?:-\s*)?url:\s*)(.+)$/.exec(line)
      if (urlMatch) {
        const value = urlMatch[2].trim().replace(/^['"]|['"]$/g, '')
        if (value === expectedInstaller || value === absoluteUrl) {
          rewroteFileUrl = true
          return `${urlMatch[1]}${absoluteUrl}`
        }
      }
    }
    return line
  })

  if (!rewroteFileUrl) {
    throw new Error(`Could not locate files[].url entry for ${expectedInstaller} in manifest`)
  }
  if (!rewroteTopPath) {
    throw new Error(`Could not locate top-level path entry for ${expectedInstaller} in manifest`)
  }

  return rewritten.join(eol)
}

/**
 * Rewrites a bridge release's `latest.yml` or `latest-arm64.yml` so its download URLs point
 * immutably at `bridgeTag` via absolute `stablyai/orca` GitHub Release URLs, preserving checksums
 * and metadata.
 *
 * Requires `manifest.version === bridgeTag` so an older carried-forward pre-bridge ARM64
 * installer can never be accidentally frozen as the bridge target.
 */
export function freezeWindowsLegacyManifest(
  manifestText,
  { bridgeTag, expectedInstaller, repo = CANONICAL_RELEASE_REPO }
) {
  assertCanonicalReleaseRepo(repo)
  const bridge = normalizeBridgeTag(bridgeTag)
  const parsed = parseWindowsUpdateManifest(manifestText)
  const manifestVersion = parseDesktopVersion(parsed.version)
  if (!manifestVersion || manifestVersion.version !== bridge.version) {
    throw new Error(
      `Bridge manifest version ${String(parsed.version)} must match bridge release ${bridge.tag} (cut the bridge release with release_windows_arm64=true)`
    )
  }

  const absoluteUrl = buildFrozenWindowsInstallerUrl({
    repo,
    bridgeTag: bridge.tag,
    installerName: expectedInstaller
  })
  if (parsed.path !== expectedInstaller && parsed.path !== absoluteUrl) {
    throw new Error(`Bridge manifest path must be ${expectedInstaller}, got ${String(parsed.path)}`)
  }
  if (!isValidBase64Sha512(parsed.sha512)) {
    throw new Error('Bridge manifest has an invalid top-level sha512')
  }
  const fileEntry = parsed.files.find(
    (item) => item.url === expectedInstaller || item.url === absoluteUrl
  )
  if (!fileEntry) {
    throw new Error(`Bridge manifest is missing files entry for ${expectedInstaller}`)
  }
  if (fileEntry.sha512 !== parsed.sha512) {
    throw new Error('Bridge manifest files[].sha512 does not match top-level sha512')
  }
  if (!Number.isSafeInteger(fileEntry.size) || fileEntry.size <= 0) {
    throw new Error('Bridge manifest has an invalid installer size')
  }

  const frozenText = rewriteManifestUrlLines(manifestText, { expectedInstaller, absoluteUrl })
  validateFrozenWindowsLegacyManifest(frozenText, {
    bridgeTag: bridge.tag,
    expectedInstaller,
    repo
  })
  return frozenText
}

/** Validates a frozen `latest.yml` or `latest-arm64.yml` against its expected bridge release. */
export function validateFrozenWindowsLegacyManifest(
  manifestText,
  { bridgeTag, expectedInstaller, repo = CANONICAL_RELEASE_REPO }
) {
  assertCanonicalReleaseRepo(repo)
  const bridge = normalizeBridgeTag(bridgeTag)
  const expectedUrl = buildFrozenWindowsInstallerUrl({
    repo,
    bridgeTag: bridge.tag,
    installerName: expectedInstaller
  })
  const parsed = parseWindowsUpdateManifest(manifestText)
  const manifestVersion = parseDesktopVersion(parsed.version)
  if (!manifestVersion || manifestVersion.version !== bridge.version) {
    throw new Error(
      `Frozen legacy manifest version ${String(parsed.version)} does not match bridge release ${bridge.tag}`
    )
  }
  if (parsed.path !== expectedUrl) {
    throw new Error(
      `Frozen legacy manifest path must be ${expectedUrl}, got ${String(parsed.path)}`
    )
  }
  if (!isValidBase64Sha512(parsed.sha512)) {
    throw new Error('Frozen legacy manifest has an invalid top-level sha512')
  }
  const fileEntry = parsed.files.find((item) => item.url === expectedUrl)
  if (!fileEntry) {
    throw new Error(`Frozen legacy manifest is missing files entry for ${expectedUrl}`)
  }
  if (fileEntry.sha512 !== parsed.sha512) {
    throw new Error('Frozen legacy manifest files[].sha512 does not match top-level sha512')
  }
  if (!Number.isSafeInteger(fileEntry.size) || fileEntry.size <= 0) {
    throw new Error('Frozen legacy manifest has an invalid installer size')
  }

  return {
    version: manifestVersion.version,
    url: expectedUrl,
    sha512: parsed.sha512,
    size: fileEntry.size,
    blockMapSize: fileEntry.blockMapSize ?? null
  }
}

export function freezeWindowsLegacyManifestsFromDir({
  fromDir,
  outDir,
  bridgeTag,
  repo = CANONICAL_RELEASE_REPO
}) {
  assertCanonicalReleaseRepo(repo)
  mkdirSync(outDir, { recursive: true })
  const written = []
  for (const target of LEGACY_WINDOWS_MANIFEST_TARGETS) {
    const sourceText = readFileSync(join(fromDir, target.manifestAsset), 'utf8')
    const frozenText = freezeWindowsLegacyManifest(sourceText, {
      bridgeTag,
      expectedInstaller: target.installerAsset,
      repo
    })
    const outPath = join(outDir, target.manifestAsset)
    writeFileSync(outPath, frozenText, 'utf8')
    written.push({ ...target, outPath })
  }
  return written
}

async function githubFetch(fetchImpl, url, token, accept = 'application/vnd.github+json') {
  const res = await fetchImpl(url, {
    headers: {
      Accept: accept,
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': API_VERSION
    }
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`GitHub request failed ${res.status} ${res.statusText}: ${body.slice(0, 300)}`)
  }
  return res
}

function isUploadedAsset(asset) {
  if (!asset) {
    return false
  }
  if (asset.state && asset.state !== 'uploaded') {
    return false
  }
  if (asset.size !== undefined && (!Number.isSafeInteger(asset.size) || asset.size <= 0)) {
    return false
  }
  return true
}

export async function freezeWindowsLegacyManifestsFromGitHub({
  repo = CANONICAL_RELEASE_REPO,
  bridgeTag,
  outDir,
  token,
  fetchImpl = fetch
}) {
  assertCanonicalReleaseRepo(repo)
  const bridge = normalizeBridgeTag(bridgeTag)
  const releaseRes = await githubFetch(
    fetchImpl,
    `https://api.github.com/repos/${CANONICAL_RELEASE_REPO}/releases/tags/${encodeURIComponent(bridge.tag)}`,
    token
  )
  const release = await releaseRes.json()
  if (release?.draft === true) {
    throw new Error(
      `Bridge release ${bridge.tag} is still a draft; only published releases may be frozen`
    )
  }
  const assetsByName = new Map(
    (Array.isArray(release?.assets) ? release.assets : []).map((asset) => [asset.name, asset])
  )

  mkdirSync(outDir, { recursive: true })
  const written = []
  for (const target of LEGACY_WINDOWS_MANIFEST_TARGETS) {
    const manifestAsset = assetsByName.get(target.manifestAsset)
    const installerAsset = assetsByName.get(target.installerAsset)
    const blockmapAsset = assetsByName.get(target.blockmapAsset)
    const missing = [
      !isUploadedAsset(manifestAsset) ? target.manifestAsset : null,
      !isUploadedAsset(installerAsset) ? target.installerAsset : null,
      !isUploadedAsset(blockmapAsset) ? target.blockmapAsset : null
    ].filter(Boolean)
    if (missing.length > 0) {
      throw new Error(`Bridge release ${bridge.tag} is missing ${missing.join(', ')}`)
    }
    const assetRes = await githubFetch(
      fetchImpl,
      `https://api.github.com/repos/${CANONICAL_RELEASE_REPO}/releases/assets/${manifestAsset.id}`,
      token,
      'application/octet-stream'
    )
    const sourceText = await assetRes.text()
    const frozenText = freezeWindowsLegacyManifest(sourceText, {
      bridgeTag: bridge.tag,
      expectedInstaller: target.installerAsset,
      repo: CANONICAL_RELEASE_REPO
    })
    const outPath = join(outDir, target.manifestAsset)
    writeFileSync(outPath, frozenText, 'utf8')
    written.push({ ...target, outPath })
  }
  return written
}

async function main() {
  const args = process.argv.slice(2)
  const getArg = (flag) => {
    const idx = args.indexOf(flag)
    return idx !== -1 ? (args[idx + 1] ?? '') : undefined
  }
  const bridgeTag = getArg('--bridge-tag')
  const outDir = getArg('--out-dir')
  const fromDir = getArg('--from-dir')
  const verifySourceDir = getArg('--verify-source-dir')
  // Never default to GITHUB_REPOSITORY: forks or orca-private runs must not bake non-canonical URLs.
  const repo = getArg('--repo') || CANONICAL_RELEASE_REPO
  if (!bridgeTag || !outDir) {
    throw new Error(
      'Usage: node config/scripts/release/publication/freeze-windows-legacy-manifests.mjs --bridge-tag <vX.Y.Z> --out-dir <dir> [--from-dir <dir>] [--verify-source-dir <dir>]'
    )
  }
  assertCanonicalReleaseRepo(repo)
  if (verifySourceDir) {
    assertBridgeClientRef(verifySourceDir)
  }

  let written
  if (fromDir) {
    written = freezeWindowsLegacyManifestsFromDir({
      fromDir: resolve(fromDir),
      outDir: resolve(outDir),
      bridgeTag,
      repo
    })
  } else {
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
    if (!token) {
      throw new Error('GH_TOKEN or GITHUB_TOKEN must be set when --from-dir is not provided')
    }
    written = await freezeWindowsLegacyManifestsFromGitHub({
      repo,
      bridgeTag,
      outDir: resolve(outDir),
      token
    })
  }

  console.log(
    `Froze ${written.map((item) => item.manifestAsset).join(', ')} to bridge release ${bridgeTag} in ${resolve(outDir)}`
  )
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
