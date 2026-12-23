// Orca's own Claude Code follows the user's Claude update channel; chats prefer the user's own install.

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { withoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../../browser/network/execution-routes/browser-network-proxy-settings-source'
import { getMainHttpClient } from '../../network/http-client'
import type { ManagedRuntime, ManagedRuntimePin } from '../../node-runtime/managed-runtime-release'
import { followLatestRelease } from '../../node-runtime/managed-runtime-latest-release'
import { requireRuntimeAnswersVersion } from '../../node-runtime/managed-runtime-version-check'
import { isMuslHost } from '../../node-runtime/linux-libc-probe'
import { resolveClaudeSettingsProxyFromEnvs } from '../../rate-limits/providers/claude/claude-settings-proxy'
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

const claudeRuntimeSettingsSchema = lazyZodSchema(() =>
  z.object({
    autoUpdatesChannel: z.enum(['latest', 'stable']).optional().catch(undefined),
    env: z.record(z.string(), z.unknown()).optional().catch(undefined)
  })
)

type ClaudeUpdateChannel = 'latest' | 'stable'
type ClaudeRuntimeSettings = {
  channel: ClaudeUpdateChannel
  userEnv: Record<string, string>
  managedEnv: Record<string, string>
}

const runtimeSettingsReads = new Map<string, Promise<ClaudeRuntimeSettings>>()
let resolveClaudeAgentEnv: (() => Readonly<Record<string, string>> | undefined) | null = null

export function setClaudeManagedRuntimeAgentEnvSource(
  resolver: (() => Readonly<Record<string, string>> | undefined) | null
): void {
  resolveClaudeAgentEnv = resolver
}

function readClaudeRuntimeSettings(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<ClaudeRuntimeSettings> {
  const configDir =
    readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR', platform) || join(homedir(), '.claude')
  const files = [join(configDir, 'settings.json'), claudeManagedSettingsFile(env, platform)]
  const key = JSON.stringify(files)
  const pending = runtimeSettingsReads.get(key)
  if (pending) {
    return pending
  }
  // Keep raw reads shared until settlement even when their release lookup is cancelled.
  const read = Promise.all(
    files.map(async (path) => {
      try {
        const parsed = claudeRuntimeSettingsSchema.safeParse(
          JSON.parse(withoutByteOrderMark(await readFile(path, 'utf8')))
        ).data
        const stringEnv = Object.fromEntries(
          Object.entries(parsed?.env ?? {}).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string'
          )
        )
        return { channel: parsed?.autoUpdatesChannel, env: stringEnv }
      } catch {
        return { channel: undefined, env: {} }
      }
    })
  )
    .then(([user, managed]) => ({
      channel: managed.channel ?? user.channel ?? 'latest',
      userEnv: user.env,
      managedEnv: managed.env
    }))
    .finally(() => runtimeSettingsReads.delete(key))
  runtimeSettingsReads.set(key, read)
  return read
}

/** Claude's own `autoUpdatesChannel`; managed settings win over the user's, and Claude defaults to latest. */
export function claudeUpdateChannel(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<ClaudeUpdateChannel> {
  return readClaudeRuntimeSettings(env, platform).then((settings) => settings.channel)
}

export type ClaudeManagedRuntimeFetchOptions = {
  networkProxySettings?: NetworkProxySettings
  agentEnv?: Readonly<Record<string, string>>
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}

function settingsLookupEnv(
  baseEnv: NodeJS.ProcessEnv | undefined,
  agentEnv: Readonly<Record<string, string>> | undefined,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv | undefined {
  if (!agentEnv) {
    return baseEnv
  }
  const configDir = readEnvironmentVariable(agentEnv, 'CLAUDE_CONFIG_DIR', platform)
  const managedPath = readEnvironmentVariable(
    agentEnv,
    'CLAUDE_CODE_MANAGED_SETTINGS_PATH',
    platform
  )
  if (configDir === undefined && managedPath === undefined) {
    return baseEnv
  }
  const source = baseEnv ?? process.env
  return {
    CLAUDE_CONFIG_DIR: configDir ?? readEnvironmentVariable(source, 'CLAUDE_CONFIG_DIR', platform),
    CLAUDE_CODE_MANAGED_SETTINGS_PATH:
      managedPath ?? readEnvironmentVariable(source, 'CLAUDE_CODE_MANAGED_SETTINGS_PATH', platform),
    PROGRAMFILES: readEnvironmentVariable(source, 'PROGRAMFILES', platform)
  }
}

function fetchClaudeManagedRuntimeWithSettings(
  url: string,
  init: RequestInit | undefined,
  runtimeSettings: ClaudeRuntimeSettings,
  agentEnv: Readonly<Record<string, string>> | undefined,
  options?: ClaudeManagedRuntimeFetchOptions
): Promise<Response> {
  const client = getMainHttpClient()
  const networkProxySettings =
    options?.networkProxySettings ?? readNetworkProxySettings() ?? undefined
  const proxy = resolveClaudeSettingsProxyFromEnvs({
    userEnv: runtimeSettings.userEnv,
    managedEnv: runtimeSettings.managedEnv,
    networkProxySettings:
      client.appliesConfiguredProxy !== false && client.fetchThroughProxy
        ? networkProxySettings
        : undefined,
    agentEnv,
    inheritedEnv: options?.env,
    appWideUsesSecureProxyKeysOnly: client.appliesConfiguredProxy === false,
    platform: options?.platform
  })
  if (proxy?.httpProxyUrl) {
    // Fail closed: a resolved Claude proxy must never bypass onto the app-wide route.
    if (!client.fetchThroughProxy) {
      throw new Error(
        'Claude configures a proxy that this host cannot enforce for runtime downloads.'
      )
    }
    return client.fetchThroughProxy(proxy, url, init, { bypassRuleStyle: 'no-proxy' })
  }
  if (proxy && !proxy.httpProxyUrl) {
    // Fail closed: an explicit direct override must never fall back onto the active app-wide proxy.
    if (!client.fetchDirect) {
      throw new Error(
        'Claude disables the app-wide proxy, which this host cannot enforce for runtime downloads.'
      )
    }
    return client.fetchDirect(url, init)
  }
  return client.fetch(url, init)
}

/** Fetches a Claude release asset through Claude's configured settings/agent proxy when set. */
export async function fetchClaudeManagedRuntimeUrl(
  url: string,
  init?: RequestInit,
  options?: ClaudeManagedRuntimeFetchOptions
): Promise<Response> {
  const signal = init?.signal ?? undefined
  const platform = options?.platform ?? process.platform
  const agentEnv = options?.agentEnv ?? resolveClaudeAgentEnv?.()
  const runtimeSettings = await waitForPromiseWithSignal(
    readClaudeRuntimeSettings(settingsLookupEnv(options?.env, agentEnv, platform), platform),
    signal
  )
  throwIfSignalAborted(signal)
  return fetchClaudeManagedRuntimeWithSettings(url, init, runtimeSettings, agentEnv, options)
}

async function fetchLatestPin(signal?: AbortSignal): Promise<ManagedRuntimePin | null> {
  const platform = claudeManagedPlatform()
  if (!platform) {
    return null
  }
  const agentEnv = resolveClaudeAgentEnv?.()
  const runtimeSettings = await waitForPromiseWithSignal(
    readClaudeRuntimeSettings(settingsLookupEnv(undefined, agentEnv, process.platform)),
    signal
  )
  throwIfSignalAborted(signal)
  const doFetch = (url: string, init?: RequestInit) =>
    fetchClaudeManagedRuntimeWithSettings(url, init, runtimeSettings, agentEnv)
  const versionResponse = await doFetch(`${RELEASES}/${runtimeSettings.channel}`, { signal })
  if (!versionResponse.ok) {
    throw new Error(`Claude release lookup failed (${versionResponse.status})`)
  }
  const version = (await versionResponse.text()).trim()
  const manifestResponse = await doFetch(
    `${RELEASES}/${encodeURIComponent(version)}/manifest.json`,
    {
      signal
    }
  )
  if (!manifestResponse.ok) {
    throw new Error(`Claude ${version} manifest lookup failed (${manifestResponse.status})`)
  }
  const manifest = manifestSchema.parse(await manifestResponse.json())
  const build = manifest.platforms[platform]
  if (manifest.version !== version || !build) {
    return null
  }
  return {
    version,
    url: `${RELEASES}/${version}/${platform}/${build.binary}`,
    archiveSha256: build.checksum,
    archiveBytes: build.size,
    format: 'file',
    members: [{ path: build.binary, sha256: build.checksum, bytes: build.size }]
  }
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
  validate: validateClaudeRelease,
  fetcher: fetchClaudeManagedRuntimeUrl
}

/** The executable inside a Claude release folder. */
export function claudeManagedExecutable(folder: string): string {
  return join(folder, process.platform === 'win32' ? 'claude.exe' : 'claude')
}
