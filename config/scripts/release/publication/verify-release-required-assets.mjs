#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import {
  WINDOWS_ARM64_BLOCKMAP_ASSET,
  WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET,
  WINDOWS_ARM64_INSTALLER_ASSET,
  WINDOWS_ARM64_MANIFEST_ASSET,
  WINDOWS_X64_BRIDGE_MANIFEST_ASSET,
  WINDOWS_X64_MANIFEST_ASSET,
  validateBlockmapBuffer,
  validateWindowsArm64ManifestForRelease
} from './windows-arm64-carry-forward.mjs'

const API_VERSION = '2022-11-28'

export function getRequiredReleaseAssetNames(tag) {
  const version = tag.replace(/^v/i, '')
  return [
    'latest-linux.yml',
    'latest-linux-arm64.yml',
    'latest-mac.yml',
<<<<<<< HEAD
    'latest.yml',
    'latest-arm64.yml',
    'topo-linux.AppImage',
    'topo-linux-arm64.AppImage',
    `topo-ide_${version}_amd64.deb`,
    `topo-ide_${version}_arm64.deb`,
    `topo-ide-${version}.x86_64.rpm`,
    `topo-ide-${version}.aarch64.rpm`,
    'topo-windows-setup.exe',
    'topo-windows-setup.exe.blockmap',
    'topo-windows-setup-arm64.exe',
    'topo-windows-setup-arm64.exe.blockmap',
    `Topo-${version}-mac.zip`,
    `Topo-${version}-mac.zip.blockmap`,
    `Topo-${version}-arm64-mac.zip`,
    `Topo-${version}-arm64-mac.zip.blockmap`,
    'topo-macos-x64.dmg',
    'topo-macos-x64.dmg.blockmap',
    'topo-macos-arm64.dmg',
    'topo-macos-arm64.dmg.blockmap'
=======
    WINDOWS_X64_MANIFEST_ASSET,
    WINDOWS_X64_BRIDGE_MANIFEST_ASSET,
    WINDOWS_ARM64_MANIFEST_ASSET,
    WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET,
    'orca-linux.AppImage',
    'orca-linux-arm64.AppImage',
    `orca-ide_${version}_amd64.deb`,
    `orca-ide_${version}_arm64.deb`,
    `orca-ide-${version}.x86_64.rpm`,
    `orca-ide-${version}.aarch64.rpm`,
    'orca-windows-setup.exe',
    'orca-windows-setup.exe.blockmap',
    'orca-windows-setup-arm64.exe',
    'orca-windows-setup-arm64.exe.blockmap',
    `Orca-${version}-mac.zip`,
    `Orca-${version}-mac.zip.blockmap`,
    `Orca-${version}-arm64-mac.zip`,
    `Orca-${version}-arm64-mac.zip.blockmap`,
    'orca-macos-x64.dmg',
    'orca-macos-x64.dmg.blockmap',
    'orca-macos-arm64.dmg',
    'orca-macos-arm64.dmg.blockmap'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  ]
}

export function extractManifestAssetNames(manifestText) {
  const names = new Set()
  for (const line of manifestText.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:-\s*)?(?:url|path):\s*['"]?([^'"]+)['"]?\s*$/)
    if (!match) {
      continue
    }
    const value = match[1].trim()
    try {
      names.add(new URL(value).pathname.split('/').findLast(Boolean) ?? value)
    } catch {
      names.add(value.split('/').findLast(Boolean) ?? value)
    }
  }
  return [...names]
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

async function fetchRelease(repo, tag, token, fetchImpl) {
  // The publish gate runs while the release is still draft.
  const res = await githubFetch(
    fetchImpl,
    `https://api.github.com/repos/${repo}/releases?per_page=100`,
    token
  )
  const releases = await res.json()
  if (!Array.isArray(releases)) {
    throw new Error(`GitHub releases response for ${repo} was not an array`)
  }
  const release = releases.find((candidate) => candidate.tag_name === tag)
  if (!release) {
    throw new Error(`Release ${repo}@${tag} was not found in the draft-aware releases list`)
  }
  return release
}

async function fetchAssetBuffer(repo, asset, token, fetchImpl) {
  const res = await githubFetch(
    fetchImpl,
    `https://api.github.com/repos/${repo}/releases/assets/${asset.id}`,
    token,
    'application/octet-stream'
  )
  return Buffer.from(await res.arrayBuffer())
}

async function fetchAssetSha512AndSize(repo, asset, token, fetchImpl) {
  const res = await githubFetch(
    fetchImpl,
    `https://api.github.com/repos/${repo}/releases/assets/${asset.id}`,
    token,
    'application/octet-stream'
  )
  const hash = createHash('sha512')
  let bytes = 0
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      hash.update(value)
      bytes += value.byteLength
    }
  } else {
    const buf = Buffer.from(await res.arrayBuffer())
    hash.update(buf)
    bytes = buf.length
  }
  return { sha512: hash.digest('base64'), bytes }
}

export async function verifyRequiredReleaseAssets({
  repo,
  tag,
  token,
  requireFreshWindowsArm64 = false,
  fetchImpl = fetch
}) {
  const release = await fetchRelease(repo, tag, token, fetchImpl)
  const assetsByName = new Map(release.assets.map((asset) => [asset.name, asset]))

  const requiredNames = new Set(getRequiredReleaseAssetNames(tag))
  const manifestNames = [
    'latest-linux.yml',
    'latest-linux-arm64.yml',
    'latest-mac.yml',
    WINDOWS_X64_MANIFEST_ASSET,
    WINDOWS_X64_BRIDGE_MANIFEST_ASSET,
    WINDOWS_ARM64_MANIFEST_ASSET,
    WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET
  ]
  const manifestBuffers = new Map()
  const manifestTexts = new Map()

  for (const manifestName of manifestNames) {
    const manifestAsset = assetsByName.get(manifestName)
    if (!manifestAsset) {
      continue
    }
    const manifestBuffer = await fetchAssetBuffer(repo, manifestAsset, token, fetchImpl)
    const manifestText = manifestBuffer.toString('utf8')
    manifestBuffers.set(manifestName, manifestBuffer)
    manifestTexts.set(manifestName, manifestText)
    // Without it, updaters on a dropped macOS install a build that cannot launch.
    if (manifestName === 'latest-mac.yml' && !/^minimumSystemVersion:/m.test(manifestText)) {
      throw new Error(`Release ${tag} latest-mac.yml has no minimumSystemVersion gate.`)
    }
    for (const referencedName of extractManifestAssetNames(manifestText)) {
      requiredNames.add(referencedName)
    }
  }

  const missing = [...requiredNames].filter((name) => !assetsByName.has(name)).sort()
  const notUploaded = [...requiredNames]
    .map((name) => assetsByName.get(name))
    .filter((asset) => asset && asset.state && asset.state !== 'uploaded')
    .map((asset) => `${asset.name}:${asset.state}`)
    .sort()
  const empty = [...requiredNames]
    .map((name) => assetsByName.get(name))
    .filter((asset) => asset && asset.size === 0)
    .map((asset) => asset.name)
    .sort()

  if (missing.length > 0 || notUploaded.length > 0 || empty.length > 0) {
    throw new Error(
      [
        `Release ${tag} is missing required assets.`,
        missing.length > 0 ? `Missing: ${missing.join(', ')}` : null,
        notUploaded.length > 0 ? `Not uploaded: ${notUploaded.join(', ')}` : null,
        empty.length > 0 ? `Empty: ${empty.join(', ')}` : null
      ]
        .filter(Boolean)
        .join('\n')
    )
  }

  // During the SignPath bridge era, stable*.yml must stay byte-identical to latest*.yml.
  if (
    !manifestBuffers
      .get(WINDOWS_X64_BRIDGE_MANIFEST_ASSET)
      .equals(manifestBuffers.get(WINDOWS_X64_MANIFEST_ASSET))
  ) {
    throw new Error(
      `Release ${tag} ${WINDOWS_X64_BRIDGE_MANIFEST_ASSET} is not byte-identical to ${WINDOWS_X64_MANIFEST_ASSET}.`
    )
  }
  if (
    !manifestBuffers
      .get(WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET)
      .equals(manifestBuffers.get(WINDOWS_ARM64_MANIFEST_ASSET))
  ) {
    throw new Error(
      `Release ${tag} ${WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET} is not byte-identical to ${WINDOWS_ARM64_MANIFEST_ASSET}.`
    )
  }

  // Verify the Windows ARM64 triple belongs together (accepting an older carried-forward version
  // unless requireFreshWindowsArm64 is explicitly requested).
  const arm64ExeAsset = assetsByName.get(WINDOWS_ARM64_INSTALLER_ASSET)
  const arm64BlockmapAsset = assetsByName.get(WINDOWS_ARM64_BLOCKMAP_ASSET)
  const arm64Manifest = validateWindowsArm64ManifestForRelease({
    manifestText: manifestTexts.get(WINDOWS_ARM64_MANIFEST_ASSET),
    targetTag: tag,
    requireFresh: requireFreshWindowsArm64,
    exeSize: arm64ExeAsset.size,
    blockmapSize: arm64BlockmapAsset.size
  })
  const blockmapBuffer = await fetchAssetBuffer(repo, arm64BlockmapAsset, token, fetchImpl)
  validateBlockmapBuffer(blockmapBuffer, arm64Manifest.size)

  const actualArm64Exe = await fetchAssetSha512AndSize(repo, arm64ExeAsset, token, fetchImpl)
  if (actualArm64Exe.bytes !== arm64Manifest.size) {
    throw new Error(
      `Release ${tag} ${WINDOWS_ARM64_INSTALLER_ASSET} downloaded size (${actualArm64Exe.bytes}) does not match ${WINDOWS_ARM64_MANIFEST_ASSET} (${arm64Manifest.size})`
    )
  }
  if (actualArm64Exe.sha512 !== arm64Manifest.sha512) {
    throw new Error(
      `Release ${tag} ${WINDOWS_ARM64_INSTALLER_ASSET} sha512 (${actualArm64Exe.sha512}) does not match ${WINDOWS_ARM64_MANIFEST_ASSET} (${arm64Manifest.sha512})`
    )
  }

  return {
    tag,
    checked: [...requiredNames].sort(),
    draft: release.draft,
    prerelease: release.prerelease,
    windowsArm64: {
      version: arm64Manifest.version,
      carriedForward: arm64Manifest.carriedForward,
      sha512: arm64Manifest.sha512,
      size: arm64Manifest.size
    }
  }
}

async function main() {
  const args = process.argv.slice(2)
  const requireFreshFlag = args.includes('--require-fresh-windows-arm64')
  const tag = args.find((arg) => !arg.startsWith('--'))
  if (!tag) {
    throw new Error(
      'Usage: node config/scripts/release/publication/verify-release-required-assets.mjs <tag> [--require-fresh-windows-arm64]'
    )
  }
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (!token) {
    throw new Error('GH_TOKEN or GITHUB_TOKEN must be set')
  }
  const repo = process.env.GITHUB_REPOSITORY || 'brandonhsz/Topoductor'
  const requireFreshWindowsArm64 =
    requireFreshFlag || process.env.REQUIRE_FRESH_WINDOWS_ARM64 === 'true'
  const result = await verifyRequiredReleaseAssets({
    repo,
    tag,
    token,
    requireFreshWindowsArm64
  })
  const arm64Note = result.windowsArm64.carriedForward
    ? `Windows ARM64 ${result.windowsArm64.version} carried forward`
    : `Windows ARM64 ${result.windowsArm64.version}`
  console.log(
    `Verified ${result.checked.length} required release assets for ${repo}@${tag} (${arm64Note})`
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
