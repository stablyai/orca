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
//      `stable*.yml`. Never delete release `vB` or replace its installer assets.
//   2. In the Azure-signed switch PR, wire this script into `.github/workflows/release-cut.yml`
//      behind a workflow input / constant (e.g. `windows_legacy_manifest_bridge_tag: vB`):
//        - Publish the new Azure-signed release's real manifests as `stable.yml` and
//          `stable-arm64.yml`.
//        - Run this script to materialize frozen `latest.yml` and `latest-arm64.yml` whose
//          `version` stays at `vB` and whose `files[].url` and `path` point to `vB`'s
//          SignPath-signed installers via immutable absolute GitHub Release download URLs:
//            node config/scripts/release/publication/freeze-windows-legacy-manifests.mjs \
//              --bridge-tag vB --out-dir dist
//          electron-updater resolves manifest URLs with `new URL(url, base)` and honors
//          absolute URLs (including deriving `.blockmap` from the absolute URL).
//        - Update `verify-release-required-assets.mjs`, `windows-arm64-carry-forward.mjs`,
//          and `release-cut.yml`'s rerun-gate to validate `stable*.yml` against the release's
//          own installers and validate `latest*.yml` with `validateFrozenWindowsLegacyManifest`
//          instead of asserting byte-equality with `stable*.yml`.
//
// Result after Part B:
//   - Pre-bridge clients (any age) read `latest*.yml` -> download SignPath-signed `vB` -> pass.
//   - Bridge (`vB`) and newer clients read `stable*.yml` -> download Azure-signed newest -> pass.
//
// Uses only Node built-ins so workflow jobs without pnpm install can import/run it directly.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  WINDOWS_ARM64_INSTALLER_ASSET,
  WINDOWS_ARM64_MANIFEST_ASSET,
  WINDOWS_X64_INSTALLER_ASSET,
  WINDOWS_X64_MANIFEST_ASSET,
  isValidBase64Sha512,
  parseDesktopVersion,
  parseWindowsUpdateManifest
} from './windows-arm64-manifest.mjs'

const API_VERSION = '2022-11-28'
const DEFAULT_REPO = 'stablyai/orca'

const LEGACY_WINDOWS_MANIFEST_TARGETS = [
  {
    arch: 'x64',
    manifestAsset: WINDOWS_X64_MANIFEST_ASSET,
    installerAsset: WINDOWS_X64_INSTALLER_ASSET
  },
  {
    arch: 'arm64',
    manifestAsset: WINDOWS_ARM64_MANIFEST_ASSET,
    installerAsset: WINDOWS_ARM64_INSTALLER_ASSET
  }
]

function normalizeBridgeTag(bridgeTag) {
  const parsed = parseDesktopVersion(bridgeTag)
  if (!parsed) {
    throw new Error(`Invalid bridge release tag: ${String(bridgeTag)}`)
  }
  return parsed
}

export function buildFrozenWindowsInstallerUrl({ repo = DEFAULT_REPO, bridgeTag, installerName }) {
  const parsed = normalizeBridgeTag(bridgeTag)
  if (typeof installerName !== 'string' || !installerName.trim() || installerName.includes('/')) {
    throw new Error(`Invalid Windows installer asset name: ${String(installerName)}`)
  }
  return `https://github.com/${repo}/releases/download/${encodeURIComponent(parsed.tag)}/${encodeURIComponent(installerName)}`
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
 * immutably at `bridgeTag` via absolute GitHub Release URLs, preserving checksums and metadata.
 *
 * Requires `manifest.version === bridgeTag` so an older carried-forward pre-bridge ARM64
 * installer can never be accidentally frozen as the bridge target.
 */
export function freezeWindowsLegacyManifest(
  manifestText,
  { bridgeTag, expectedInstaller, repo = DEFAULT_REPO }
) {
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
  { bridgeTag, expectedInstaller, repo = DEFAULT_REPO }
) {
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
  repo = DEFAULT_REPO
}) {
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

export async function freezeWindowsLegacyManifestsFromGitHub({
  repo = DEFAULT_REPO,
  bridgeTag,
  outDir,
  token,
  fetchImpl = fetch
}) {
  const bridge = normalizeBridgeTag(bridgeTag)
  const releaseRes = await githubFetch(
    fetchImpl,
    `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(bridge.tag)}`,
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
    if (!manifestAsset || !installerAsset) {
      throw new Error(
        `Bridge release ${bridge.tag} is missing ${!manifestAsset ? target.manifestAsset : target.installerAsset}`
      )
    }
    const assetRes = await githubFetch(
      fetchImpl,
      `https://api.github.com/repos/${repo}/releases/assets/${manifestAsset.id}`,
      token,
      'application/octet-stream'
    )
    const sourceText = await assetRes.text()
    const frozenText = freezeWindowsLegacyManifest(sourceText, {
      bridgeTag: bridge.tag,
      expectedInstaller: target.installerAsset,
      repo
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
  const repo = getArg('--repo') || process.env.GITHUB_REPOSITORY || DEFAULT_REPO
  if (!bridgeTag || !outDir) {
    throw new Error(
      'Usage: node config/scripts/release/publication/freeze-windows-legacy-manifests.mjs --bridge-tag <vX.Y.Z> --out-dir <dir> [--from-dir <dir>] [--repo <owner/repo>]'
    )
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
