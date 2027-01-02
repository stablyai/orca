// Orca's own Grok is the unified 2.x build from xAI's feed, verified by the sha256 published beside it.
// 2.x has its own sign-in, so a copy still on 1.x keeps following Grok's npm package (1.x only).

import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createBrotliDecompress } from 'node:zlib'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { readFetchResponseTextWithinLimit } from '#shared/network/fetch-response-body'
import {
  fetchGrokUnifiedLatest,
  GROK_UNIFIED_FEEDS,
  grokUnifiedPointer
} from '../agent-cli-update/grok-unified-release'
import { getMainHttpClient } from '../network/http-client'
import type { ManagedAgentCli, ManagedRuntimePin } from '../node-runtime/managed-runtime-release'
import { followLatestRelease } from '../node-runtime/managed-runtime-latest-release'
import { requireRuntimeAnswersVersion } from '../node-runtime/managed-runtime-version-check'
import { runtimeDownloadBytes } from '../node-runtime/runtime-download-size'
import { compareAppVersions, parseCliVersion } from '#shared/app-lifecycle/identity/app-version'

const LABEL = 'Grok'
const REGISTRY = 'https://registry.npmjs.org'
const PACKAGE = '@xai-official/grok'

// A 2.x published here would move 1.x copies to it.
const latestSchema = lazyZodSchema(() => z.object({ version: z.string().regex(/^1\.\d+\.\d+$/) }))
const platformPackageSchema = lazyZodSchema(() =>
  z.object({
    version: z.string(),
    dist: z.object({
      tarball: z.string().url().startsWith(`${REGISTRY}/`),
      integrity: z.string().startsWith('sha512-')
    })
  })
)

/** The npm package holding this host's 1.x build; its Linux builds are static, so they run on musl too. */
function grokPlatformPackage(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string | null {
  const supported =
    ['darwin', 'linux', 'win32'].includes(platform) && ['arm64', 'x64'].includes(arch)
  return supported ? `${PACKAGE}-${platform}-${arch}` : null
}

const grokCommand = (): string => (process.platform === 'win32' ? 'bin/grok.exe' : 'bin/grok')

/** npm's `sha512-<base64>` integrity as hex; null for anything that is not one sha512. */
function npmSha512Hex(integrity: string): string | null {
  const hex = Buffer.from(integrity.slice('sha512-'.length), 'base64').toString('hex')
  return integrity.startsWith('sha512-') && hex.length === 128 ? hex : null
}

async function registryJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await getMainHttpClient().fetch(url, {
    headers: { Accept: 'application/json' },
    signal
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`${LABEL} release lookup failed (${response.status})`)
  }
  return response.json()
}

async function fetchNpmPin(signal?: AbortSignal): Promise<ManagedRuntimePin | null> {
  const platformPackage = grokPlatformPackage()
  if (!platformPackage) {
    return null
  }
  const { version } = latestSchema.parse(
    await registryJson(`${REGISTRY}/${PACKAGE}/latest`, signal)
  )
  const build = platformPackageSchema.parse(
    await registryJson(`${REGISTRY}/${platformPackage}/${version}`, signal)
  )
  const sha512 = npmSha512Hex(build.dist.integrity)
  if (build.version !== version || !sha512) {
    throw new Error(`${LABEL} ${version} has no matching build for ${platformPackage}`)
  }
  return {
    version,
    url: build.dist.tarball,
    archiveSha512: sha512,
    archiveBytes: await runtimeDownloadBytes(build.dist.tarball, LABEL, signal),
    format: 'tar.gz',
    executables: [grokCommand()]
  }
}

const UNIFIED_VERSION = /^\d+\.\d+\.\d+$/
const FEED_TEXT_MAX_BYTES = 4 * 1024
const UNIFIED_OS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'macos',
  linux: 'linux',
  win32: 'windows'
}
const UNIFIED_CPU: Partial<Record<string, string>> = { arm64: 'aarch64', x64: 'x86_64' }

/** The unified feed's build for this host; its Linux builds are static too. */
function grokUnifiedAsset(version: string): string | null {
  const os = UNIFIED_OS[process.platform]
  const cpu = UNIFIED_CPU[process.arch]
  return os && cpu
    ? `agent-host-${version}-${os}-${cpu}${process.platform === 'win32' ? '.exe' : ''}`
    : null
}

async function feedText(url: string, signal?: AbortSignal): Promise<string> {
  const response = await getMainHttpClient().fetch(url, { signal })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`${LABEL} release lookup failed (${response.status})`)
  }
  return readFetchResponseTextWithinLimit(response, FEED_TEXT_MAX_BYTES)
}

async function fetchUnifiedPin(signal?: AbortSignal): Promise<ManagedRuntimePin | null> {
  const version = await fetchGrokUnifiedLatest(
    'unified',
    grokUnifiedPointer(),
    (url) => feedText(url, signal),
    UNIFIED_VERSION
  )
  const asset = grokUnifiedAsset(version)
  if (!asset) {
    return null
  }
  let lastError: unknown
  for (const base of GROK_UNIFIED_FEEDS) {
    const url: string = `${base}/unified/${asset}`
    try {
      const [sha256, name] = (await feedText(`${url}.sha256`, signal)).trim().split(/\s+/)
      if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256) || name !== asset) {
        throw new Error(`${LABEL} ${version} publishes no checksum for ${asset}`)
      }
      const bytes = await runtimeDownloadBytes(url, LABEL, signal)
      return {
        version,
        url,
        archiveSha256: sha256,
        archiveBytes: bytes,
        format: 'file',
        members: [{ path: grokCommand(), sha256, bytes }]
      }
    } catch (error) {
      signal?.throwIfAborted()
      lastError = error
    }
  }
  throw lastError
}

const npmReleases = followLatestRelease(fetchNpmPin)
const unifiedReleases = followLatestRelease(fetchUnifiedPin)
let installedVersion: string | null | undefined

/** The releases Orca's copy follows, or null before the host's own copy has been read. 2.x asks a 1.x
 *  user to sign in again, so only an explicit choice may make this answer otherwise. */
function followedReleases(): typeof unifiedReleases | null {
  if (installedVersion === undefined) {
    return null
  }
  return installedVersion !== null && compareAppVersions(installedVersion, '2.0.0') < 0
    ? npmReleases
    : unifiedReleases
}

const executable = (folder: string): string => join(folder, ...grokCommand().split('/'))

// The package ships its binary brotli-compressed to fit npm's size limit.
async function unpackGrok(folder: string): Promise<void> {
  const command = executable(folder)
  const compressed = join(folder, 'package', `${grokCommand()}.br`)
  await mkdir(join(folder, 'bin'), { recursive: true })
  await pipeline(
    createReadStream(compressed),
    createBrotliDecompress(),
    createWriteStream(command, { mode: 0o755 })
  )
  await rm(join(folder, 'package'), { recursive: true, force: true })
}

export const GROK_MANAGED_CLI: ManagedAgentCli = {
  runtime: {
    label: LABEL,
    root: (dataDirectory) => join(dataDirectory, 'agent-runtimes', 'grok'),
    noteInstalled: (version) => {
      installedVersion = version
    },
    pin: () => followedReleases()?.pin() ?? null,
    refreshPin: async (signal) => {
      const releases = followedReleases()
      if (!releases) {
        throw new Error(`Couldn't read the installed ${LABEL} files on this host.`)
      }
      await releases.refreshPin(signal)
    },
    prepare: async (folder, pin) => {
      if (pin.format === 'tar.gz') {
        await unpackGrok(folder)
      }
    },
    validate: (folder, pin, signal) =>
      requireRuntimeAnswersVersion(
        executable(folder),
        LABEL,
        pin.version,
        (answered) => parseCliVersion(answered) === pin.version,
        signal
      )
  },
  available: () => grokPlatformPackage() !== null,
  executable
}
