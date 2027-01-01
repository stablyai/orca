// Orca's own Claude Code follows the user's Claude update channel; chats prefer the user's own install.

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { httpStatusError } from '../../network/transient-download-error'
import { getMainHttpClient } from '../../network/http-client'
import type { ManagedRuntime, ManagedRuntimePin } from '../../node-runtime/managed-runtime-release'
import { followLatestRelease } from '../../node-runtime/managed-runtime-latest-release'
import { requireRuntimeAnswersVersion } from '../../node-runtime/managed-runtime-version-check'
import { isMuslHost } from '../../node-runtime/linux-libc-probe'
import { claudeManagedSettingsFile } from '../configuration/claude-managed-settings-file'

const RELEASES = 'https://downloads.claude.ai/claude-code-releases'

const manifestSchema = lazyZodSchema(() =>
  z.object({
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    platforms: z.record(
      z.string(),
      z.object({
        binary: z.string().regex(/^claude(\.exe)?$/),
        checksum: z.string().regex(/^[a-f0-9]{64}$/),
        size: z.number().int().positive()
      })
    )
  })
)

/** The release folder name this host downloads; null where Claude ships no native build. */
export function claudeManagedPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  musl: boolean = isMuslHost()
): string | null {
  if (arch !== 'x64' && arch !== 'arm64') {
    return null
  }
  if (platform === 'darwin' || platform === 'win32') {
    return `${platform}-${arch}`
  }
  return platform === 'linux' ? `linux-${arch}${musl ? '-musl' : ''}` : null
}

const channelSettingsSchema = lazyZodSchema(() =>
  z.object({
    autoUpdatesChannel: z.enum(['latest', 'stable']).optional()
  })
)

type ClaudeUpdateChannel = 'latest' | 'stable'
const channelReads = new Map<string, Promise<ClaudeUpdateChannel>>()
const pinChannels = new WeakMap<ManagedRuntimePin, ClaudeUpdateChannel>()

export const claudePinChannel = (pin: ManagedRuntimePin) => pinChannels.get(pin)

/** Claude's own `autoUpdatesChannel`; managed settings win over the user's, and Claude defaults to latest. */
export function claudeUpdateChannel(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<ClaudeUpdateChannel> {
  const configDir = env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  const files = [join(configDir, 'settings.json'), claudeManagedSettingsFile(env, platform)]
  const key = JSON.stringify(files)
  const pending = channelReads.get(key)
  if (pending) {
    return pending
  }
  // Keep raw reads shared until settlement even when their release lookup is cancelled.
  const read = Promise.all(
    files.map(async (path) => {
      try {
        return channelSettingsSchema.safeParse(
          JSON.parse(withoutByteOrderMark(await readFile(path, 'utf8')))
        ).data?.autoUpdatesChannel
      } catch {
        return undefined
      }
    })
  )
    .then((channels) => channels.findLast((channel) => channel !== undefined) ?? 'latest')
    .finally(() => channelReads.delete(key))
  channelReads.set(key, read)
  return read
}

async function fetchLatestPin(signal?: AbortSignal): Promise<ManagedRuntimePin | null> {
  const platform = claudeManagedPlatform()
  if (!platform) {
    return null
  }
  const channel = await waitForPromiseWithSignal(claudeUpdateChannel(), signal)
  throwIfSignalAborted(signal)
  const { fetch } = getMainHttpClient()
  const versionResponse = await fetch(`${RELEASES}/${channel}`, { signal })
  if (!versionResponse.ok) {
    const { status } = versionResponse
    throw httpStatusError(`Claude release lookup failed (${status})`, status)
  }
  const version = (await versionResponse.text()).trim()
  const manifestResponse = await fetch(`${RELEASES}/${encodeURIComponent(version)}/manifest.json`, {
    signal
  })
  if (!manifestResponse.ok) {
    const { status } = manifestResponse
    throw httpStatusError(`Claude ${version} manifest lookup failed (${status})`, status)
  }
  const manifest = manifestSchema.parse(await manifestResponse.json())
  const build = manifest.platforms[platform]
  if (manifest.version !== version || !build) {
    return null
  }
  const pin: ManagedRuntimePin = {
    version,
    url: `${RELEASES}/${version}/${platform}/${build.binary}`,
    archiveSha256: build.checksum,
    archiveBytes: build.size,
    format: 'file',
    members: [{ path: build.binary, sha256: build.checksum, bytes: build.size }]
  }
  pinChannels.set(pin, channel)
  return pin
}

async function validateClaudeRelease(
  folder: string,
  pin: ManagedRuntimePin,
  signal: AbortSignal
): Promise<void> {
  await requireRuntimeAnswersVersion(
    claudeManagedExecutable(folder),
    'Claude',
    pin.version,
    (answered) => answered.startsWith(pin.version),
    signal
  )
}

export const CLAUDE_MANAGED_RUNTIME: ManagedRuntime = {
  label: 'Claude',
  root: (dataDirectory) => join(dataDirectory, 'agent-runtimes', 'claude'),
  ...followLatestRelease(fetchLatestPin),
  validate: validateClaudeRelease
}

/** The executable inside a Claude release folder. */
export function claudeManagedExecutable(folder: string): string {
  return join(folder, process.platform === 'win32' ? 'claude.exe' : 'claude')
}
