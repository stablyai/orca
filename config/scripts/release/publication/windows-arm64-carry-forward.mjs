#!/usr/bin/env node

<<<<<<< HEAD
// Carry forward the most recent published Windows ARM64 release triple
// (topo-windows-setup-arm64.exe, .blockmap, latest-arm64.yml) when Windows ARM64 is off.
=======
// Carry forward the most recent published Windows ARM64 release assets
// (orca-windows-setup-arm64.exe, .blockmap, latest-arm64.yml, stable-arm64.yml) when Windows ARM64 is off.
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
// Uses only Node built-ins so jobs without pnpm install can execute it directly.

import { createHash } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  createWriteStream,
  mkdirSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import {
  WINDOWS_ARM64_ASSET_NAMES,
  WINDOWS_ARM64_BLOCKMAP_ASSET,
  WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET,
  WINDOWS_ARM64_INSTALLER_ASSET,
  WINDOWS_ARM64_MANIFEST_ASSET,
  WINDOWS_X64_BRIDGE_MANIFEST_ASSET,
  WINDOWS_X64_MANIFEST_ASSET,
  compareDesktopVersions,
  formatWindowsArm64CarryForwardReleaseNote,
  hashFile,
  isValidBase64Sha512,
  parseDesktopVersion,
  parseWindowsUpdateManifest,
  validateBlockmapBuffer,
  validateWindowsArm64ManifestForRelease,
  verifyLocalWindowsArm64Triple
} from './windows-arm64-manifest.mjs'

export {
  WINDOWS_ARM64_ASSET_NAMES,
  WINDOWS_ARM64_BLOCKMAP_ASSET,
  WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET,
  WINDOWS_ARM64_INSTALLER_ASSET,
  WINDOWS_ARM64_MANIFEST_ASSET,
  WINDOWS_X64_BRIDGE_MANIFEST_ASSET,
  WINDOWS_X64_MANIFEST_ASSET,
  compareDesktopVersions,
  formatWindowsArm64CarryForwardReleaseNote,
  isValidBase64Sha512,
  parseDesktopVersion,
  parseWindowsUpdateManifest,
  validateBlockmapBuffer,
  validateWindowsArm64ManifestForRelease,
  verifyLocalWindowsArm64Triple
}

const API_VERSION = '2022-11-28'

function extractArm64Assets(release) {
  const byName = new Map()
  for (const asset of Array.isArray(release?.assets) ? release.assets : []) {
    if (
      asset &&
      typeof asset.name === 'string' &&
      Number.isSafeInteger(asset.size) &&
      asset.size > 0 &&
      (!asset.state || asset.state === 'uploaded')
    ) {
      byName.set(asset.name, asset)
    }
  }
  const exe = byName.get(WINDOWS_ARM64_INSTALLER_ASSET)
  const blockmap = byName.get(WINDOWS_ARM64_BLOCKMAP_ASSET)
  const manifest = byName.get(WINDOWS_ARM64_MANIFEST_ASSET)
  const bridgeManifest = byName.get(WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET) ?? null
  return exe && blockmap && manifest ? { exe, blockmap, manifest, bridgeManifest } : null
}

/** Selects published prior releases carrying all three ARM64 assets, newest-first; stable skips RCs. */
export function selectCarryForwardCandidateReleases(releases, targetTag) {
  const target = parseDesktopVersion(targetTag)
  if (!target) {
    throw new Error(`Invalid desktop release tag: ${targetTag}`)
  }
  return (Array.isArray(releases) ? releases : [])
    .filter((release) => release?.draft === false && typeof release.tag_name === 'string')
    .map((release) => ({
      release,
      parsed: parseDesktopVersion(release.tag_name),
      assets: extractArm64Assets(release)
    }))
    .filter(({ release, parsed, assets }) => {
      if (!parsed || !assets || compareDesktopVersions(parsed, target) >= 0) {
        return false
      }
      if (target.rc === null) {
        return parsed.rc === null && release.prerelease !== true
      }
      return target.suffix === null
        ? parsed.suffix === null
        : parsed.suffix === null || parsed.suffix === target.suffix
    })
    .sort((left, right) => compareDesktopVersions(right.parsed, left.parsed))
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

export async function fetchAllRepoReleases(repo, token, fetchImpl = fetch) {
  const releases = []
  for (let page = 1; ; page += 1) {
    const res = await githubFetch(
      fetchImpl,
      `https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`,
      token
    )
    const pageReleases = await res.json()
    if (!Array.isArray(pageReleases)) {
      throw new Error(`GitHub releases response page ${page} for ${repo} was not an array`)
    }
    releases.push(...pageReleases)
    if (pageReleases.length < 100) {
      break
    }
  }
  return releases
}

async function findReleaseByTag(repo, targetTag, token, fetchImpl) {
  for (let page = 1; ; page += 1) {
    const res = await githubFetch(
      fetchImpl,
      `https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`,
      token
    )
    const pageReleases = await res.json()
    if (!Array.isArray(pageReleases)) {
      throw new Error(`GitHub releases response page ${page} for ${repo} was not an array`)
    }
    const found = pageReleases.find((candidate) => candidate?.tag_name === targetTag)
    if (found) {
      return found
    }
    if (pageReleases.length < 100) {
      return null
    }
  }
}

async function streamAssetHashesAndSize(repo, asset, token, fetchImpl) {
  const res = await githubFetch(
    fetchImpl,
    `https://api.github.com/repos/${repo}/releases/assets/${asset.id}`,
    token,
    'application/octet-stream'
  )
  const sha512 = createHash('sha512')
  const sha256 = createHash('sha256')
  let bytes = 0
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      sha512.update(value)
      sha256.update(value)
      bytes += value.byteLength
    }
  } else {
    const buf = Buffer.from(await res.arrayBuffer())
    sha512.update(buf)
    sha256.update(buf)
    bytes = buf.length
  }
  const actualSha256 = sha256.digest('hex')
  if (typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')) {
    const expectedSha256 = asset.digest.slice('sha256:'.length).toLowerCase()
    if (actualSha256 !== expectedSha256) {
      throw new Error(
        `Streamed ${asset.name} sha256 (${actualSha256}) does not match GitHub asset digest (${expectedSha256})`
      )
    }
  }
  return { sha512: sha512.digest('base64'), bytes }
}

/** Validates a draft release's existing ARM64 triple (manifest, blockmap, streamed exe SHA-512). */
export async function verifyDraftWindowsArm64Triple({
  repo,
  release,
  targetTag,
  token,
  fetchImpl = fetch
}) {
  const draftRelease = release ?? (await findReleaseByTag(repo, targetTag, token, fetchImpl))
  const assets = extractArm64Assets(draftRelease)
  if (!assets) {
    return { valid: false, reason: 'missing required ARM64 assets on draft' }
  }
  // Propagate GitHub transport errors so a transient 5xx cannot misclassify or clobber valid draft assets.
  const manifestRes = await githubFetch(
    fetchImpl,
    `https://api.github.com/repos/${repo}/releases/assets/${assets.manifest.id}`,
    token,
    'application/octet-stream'
  )
  const manifestBytes = Buffer.from(await manifestRes.arrayBuffer())
  const missingBridgeManifest = !assets.bridgeManifest
  let mismatchedBridgeManifest = false
  if (assets.bridgeManifest) {
    const bridgeManifestRes = await githubFetch(
      fetchImpl,
      `https://api.github.com/repos/${repo}/releases/assets/${assets.bridgeManifest.id}`,
      token,
      'application/octet-stream'
    )
    const bridgeManifestBytes = Buffer.from(await bridgeManifestRes.arrayBuffer())
    mismatchedBridgeManifest = !manifestBytes.equals(bridgeManifestBytes)
  }
  const bridgeManifestNeedsRepair = missingBridgeManifest || mismatchedBridgeManifest
  const manifestText = manifestBytes.toString('utf8')
  let manifest
  try {
    manifest = validateWindowsArm64ManifestForRelease({
      manifestText,
      targetTag,
      requireFresh: false,
      exeSize: assets.exe.size,
      blockmapSize: assets.blockmap.size
    })
  } catch (error) {
    return { valid: false, reason: error instanceof Error ? error.message : String(error) }
  }

  const blockmapRes = await githubFetch(
    fetchImpl,
    `https://api.github.com/repos/${repo}/releases/assets/${assets.blockmap.id}`,
    token,
    'application/octet-stream'
  )
  const blockmapBuffer = Buffer.from(await blockmapRes.arrayBuffer())
  let blockmap
  try {
    blockmap = validateBlockmapBuffer(blockmapBuffer, manifest.size)
  } catch (error) {
    return { valid: false, reason: error instanceof Error ? error.message : String(error) }
  }

  const exe = await streamAssetHashesAndSize(repo, assets.exe, token, fetchImpl)
  if (exe.bytes !== manifest.size) {
    return {
      valid: false,
      reason: `${WINDOWS_ARM64_INSTALLER_ASSET} streamed size (${exe.bytes}) does not match ${WINDOWS_ARM64_MANIFEST_ASSET} size (${manifest.size})`
    }
  }
  if (exe.sha512 !== manifest.sha512) {
    return {
      valid: false,
      reason: `${WINDOWS_ARM64_INSTALLER_ASSET} sha512 (${exe.sha512}) does not match ${WINDOWS_ARM64_MANIFEST_ASSET} (${manifest.sha512})`
    }
  }

  return {
    valid: true,
    version: manifest.version,
    carriedForward: manifest.carriedForward,
    bridgeManifestNeedsRepair,
    missingBridgeManifest,
    mismatchedBridgeManifest,
    manifestBytes,
    size: manifest.size,
    sha512: manifest.sha512,
    chunkCount: blockmap.chunkCount
  }
}

/** Inspects a draft release's existing ARM64 triple, returning null when absent or invalid. */
export async function inspectDraftWindowsArm64Assets({
  repo,
  release,
  targetTag,
  token,
  fetchImpl = fetch
}) {
  const verified = await verifyDraftWindowsArm64Triple({
    repo,
    release,
    targetTag,
    token,
    fetchImpl
  })
  if (!verified.valid) {
    return null
  }
  return {
    version: verified.version,
    carriedForward: verified.carriedForward
  }
}

export async function resolveCarryForwardWindowsArm64({
  repo,
  targetTag,
  token,
  releases,
  sourceTag,
  fetchImpl = fetch
}) {
  const allReleases = releases ?? (await fetchAllRepoReleases(repo, token, fetchImpl))
  let candidates
  if (sourceTag) {
    const explicit = allReleases.find((r) => r?.draft === false && r.tag_name === sourceTag)
    const assets = explicit ? extractArm64Assets(explicit) : null
    if (!explicit || !assets) {
      throw new Error(
        `Explicit Windows ARM64 carry-forward source release ${sourceTag} is missing or incomplete`
      )
    }
    candidates = [{ release: explicit, assets }]
  } else {
    candidates = selectCarryForwardCandidateReleases(allReleases, targetTag)
  }

  const failures = []
  for (const candidate of candidates) {
    const candidateTag = candidate.release.tag_name
    try {
      const res = await githubFetch(
        fetchImpl,
        `https://api.github.com/repos/${repo}/releases/assets/${candidate.assets.manifest.id}`,
        token,
        'application/octet-stream'
      )
      const manifestBytes = Buffer.from(await res.arrayBuffer())
      if (candidate.assets.bridgeManifest) {
        const bridgeRes = await githubFetch(
          fetchImpl,
          `https://api.github.com/repos/${repo}/releases/assets/${candidate.assets.bridgeManifest.id}`,
          token,
          'application/octet-stream'
        )
        const bridgeBytes = Buffer.from(await bridgeRes.arrayBuffer())
        if (!manifestBytes.equals(bridgeBytes)) {
          throw new Error(
            `${WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET} is not byte-identical to ${WINDOWS_ARM64_MANIFEST_ASSET}`
          )
        }
      }
      const manifestText = manifestBytes.toString('utf8')
      const manifest = validateWindowsArm64ManifestForRelease({
        manifestText,
        targetTag,
        requireFresh: false,
        exeSize: candidate.assets.exe.size,
        blockmapSize: candidate.assets.blockmap.size
      })
      return {
        sourceTag: candidateTag,
        version: manifest.version,
        manifestText,
        manifest,
        assets: candidate.assets
      }
    } catch (error) {
      failures.push(`${candidateTag}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  throw new Error(
    [
      `Could not find a valid published release to carry forward Windows ARM64 assets for ${targetTag}.`,
      failures.length > 0 ? `Rejected candidates:\n  ${failures.join('\n  ')}` : null
    ]
      .filter(Boolean)
      .join('\n')
  )
}

async function downloadAssetToFile({ repo, asset, destPath, token, fetchImpl }) {
  mkdirSync(dirname(destPath), { recursive: true })
  const res = await githubFetch(
    fetchImpl,
    `https://api.github.com/repos/${repo}/releases/assets/${asset.id}`,
    token,
    'application/octet-stream'
  )
  if (res.body && typeof res.body.getReader === 'function') {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(destPath))
  } else {
    writeFileSync(destPath, Buffer.from(await res.arrayBuffer()))
  }

  const actualSize = statSync(destPath).size
  if (actualSize !== asset.size) {
    throw new Error(
      `Downloaded ${asset.name} size (${actualSize}) does not match GitHub asset size (${asset.size})`
    )
  }
  if (typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')) {
    const expectedSha256 = asset.digest.slice('sha256:'.length).toLowerCase()
    const { digest: actualSha256 } = await hashFile(destPath, 'sha256', 'hex')
    if (actualSha256 !== expectedSha256) {
      throw new Error(
        `Downloaded ${asset.name} sha256 (${actualSha256}) does not match GitHub asset digest (${expectedSha256})`
      )
    }
  }
}

export async function downloadCarryForwardWindowsArm64Assets({
  repo,
  targetTag,
  sourceTag,
  destDir,
  token,
  releases,
  fetchImpl = fetch
}) {
  const resolved = await resolveCarryForwardWindowsArm64({
    repo,
    targetTag,
    token,
    releases,
    sourceTag,
    fetchImpl
  })
  mkdirSync(destDir, { recursive: true })
  const assetsToDownload = [
    resolved.assets.manifest,
    ...(resolved.assets.bridgeManifest ? [resolved.assets.bridgeManifest] : []),
    resolved.assets.blockmap,
    resolved.assets.exe
  ]
  for (const asset of assetsToDownload) {
    await downloadAssetToFile({
      repo,
      asset,
      destPath: join(destDir, asset.name),
      token,
      fetchImpl
    })
  }
  // Pre-bridge source releases only carried latest-arm64.yml; materialize the byte-identical bridge manifest.
  if (!resolved.assets.bridgeManifest) {
    copyFileSync(
      join(destDir, WINDOWS_ARM64_MANIFEST_ASSET),
      join(destDir, WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET)
    )
  }
  const verified = await verifyLocalWindowsArm64Triple({
    dir: destDir,
    targetTag,
    requireFresh: false
  })
  return {
    sourceTag: resolved.sourceTag,
    version: verified.version,
    sha512: verified.sha512,
    size: verified.size,
    chunkCount: verified.chunkCount
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  if (command === 'download') {
    const positional = []
    let sourceTag = ''
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--source-tag') {
        sourceTag = rest[++i] ?? ''
        continue
      }
      positional.push(rest[i])
    }
    const [targetTag, destDir] = positional
    if (!targetTag || !destDir) {
      throw new Error(
        'Usage: node config/scripts/release/publication/windows-arm64-carry-forward.mjs download <targetTag> <destDir> [--source-tag <tag>]'
      )
    }
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
    if (!token) {
      throw new Error('GH_TOKEN or GITHUB_TOKEN must be set')
    }
    const repo = process.env.GITHUB_REPOSITORY || 'brandonhsz/Topoductor'
    const result = await downloadCarryForwardWindowsArm64Assets({
      repo,
      targetTag,
      sourceTag: sourceTag || undefined,
      destDir: resolve(destDir),
      token
    })
    console.log(
      `Carried forward Windows ARM64 ${result.version} from ${result.sourceTag} ` +
        `(${result.size} bytes, ${result.chunkCount} blockmap chunks, sha512=${result.sha512})`
    )
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `source_tag=${result.sourceTag}\nversion=${result.version}\n`
      )
    }
    return
  }

  if (command === 'verify-local') {
    const requireFresh = rest.includes('--require-fresh')
    const allowMissingBridgeManifest = rest.includes('--allow-missing-bridge-manifest')
    const [targetTag, dir] = rest.filter(
      (arg) => arg !== '--require-fresh' && arg !== '--allow-missing-bridge-manifest'
    )
    if (!targetTag || !dir) {
      throw new Error(
        'Usage: node config/scripts/release/publication/windows-arm64-carry-forward.mjs verify-local <targetTag> <dir> [--require-fresh] [--allow-missing-bridge-manifest]'
      )
    }
    const result = await verifyLocalWindowsArm64Triple({
      dir: resolve(dir),
      targetTag,
      requireFresh,
      requireBridgeManifest: !allowMissingBridgeManifest
    })
    const mode = result.carriedForward ? `carried forward on ${targetTag}` : `matches ${targetTag}`
    console.log(
      `Verified Windows ARM64 triple (version ${result.version}, ${mode}, ${result.size} bytes, ${result.chunkCount} blockmap chunks)`
    )
    return
  }

  if (command === 'verify-draft') {
    const positional = []
    let repairBridgeDir = ''
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--repair-bridge-manifest-dir') {
        repairBridgeDir = rest[++i] ?? ''
        continue
      }
      positional.push(rest[i])
    }
    const [targetTag] = positional
    if (!targetTag) {
      throw new Error(
        'Usage: node config/scripts/release/publication/windows-arm64-carry-forward.mjs verify-draft <targetTag> [--repair-bridge-manifest-dir <dir>]'
      )
    }
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
    if (!token) {
      throw new Error('GH_TOKEN or GITHUB_TOKEN must be set')
    }
    const repo = process.env.GITHUB_REPOSITORY || 'brandonhsz/Topoductor'
    const result = await verifyDraftWindowsArm64Triple({ repo, targetTag, token })
    if (!result.valid) {
      console.error(`Existing draft ${targetTag} Windows ARM64 triple is invalid: ${result.reason}`)
      process.exitCode = 2
      return
    }
    if (result.bridgeManifestNeedsRepair) {
      const defect = result.missingBridgeManifest ? 'missing' : 'mismatched'
      if (!repairBridgeDir) {
        console.error(
          `Existing draft ${targetTag} Windows ARM64 triple has ${defect} ${WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET}`
        )
        process.exitCode = 2
        return
      }
      const absRepairDir = resolve(repairBridgeDir)
      mkdirSync(absRepairDir, { recursive: true })
      writeFileSync(join(absRepairDir, WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET), result.manifestBytes)
      const mode = result.carriedForward
        ? `carried forward on ${targetTag}`
        : `matches ${targetTag}`
      console.log(
        `Verified existing draft Windows ARM64 triple (version ${result.version}, ${mode}); re-materialized ${defect} ${WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET} in ${absRepairDir}`
      )
      if (process.env.GITHUB_OUTPUT) {
        appendFileSync(
          process.env.GITHUB_OUTPUT,
          `arm64_status=${result.carriedForward ? 'reused-carried' : 'reused-fresh'}\nrepair_bridge_manifest=true\n`
        )
      }
      return
    }
    const mode = result.carriedForward ? `carried forward on ${targetTag}` : `matches ${targetTag}`
    console.log(
      `Verified existing draft Windows ARM64 triple (version ${result.version}, ${mode}, ${result.size} bytes, ${result.chunkCount} blockmap chunks)`
    )
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `arm64_status=${result.carriedForward ? 'reused-carried' : 'reused-fresh'}\nrepair_bridge_manifest=false\n`
      )
    }
    return
  }

  throw new Error(
    'Usage: node config/scripts/release/publication/windows-arm64-carry-forward.mjs <download|verify-local|verify-draft> ...'
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
