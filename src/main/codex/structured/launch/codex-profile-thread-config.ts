import { createHmac, randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'
import { openLocalRegularFile } from '../../../filesystem/local-file-io/local-regular-file-read'
import {
  codexProfileFileName,
  codexProfileInvalidMessage,
  isCodexProfileName
} from '../../../../shared/agent-launch/startup/codex-profile'
import {
  readCodexProfileFile,
  copiedCodexProfileSource
} from '../../configuration/homes/codex-managed-home-profiles'
import { codexProfileHomeBinding } from '../../configuration/homes/codex-profile-home-binding'

/** Refuses a saved profile when the launch's account home no longer matches its picker binding. */
export function assertCodexProfileHomeBinding(args: {
  profile: string | undefined
  resumeThreadId: string | null
  binding: string | undefined
  codexHome: string
  accountId: string | null | undefined
}): void {
  if (
    args.profile &&
    !args.resumeThreadId &&
    args.binding !== undefined &&
    args.binding !== codexProfileHomeBinding(args.codexHome, args.accountId)
  ) {
    throw new Error('The Codex account changed. Choose the profile again before launching.')
  }
}

/** Read the profile config once and the server names it adds to the thread's MCP owner set. */
export async function resolveCodexChatProfile(args: {
  profile: string | undefined
  binding: string | undefined
  resumeThreadId: string | null
  codexHome: string
  accountId: string | null | undefined
  previousHome: string | undefined
}): Promise<{
  config: Record<string, unknown> | null
  servers: Record<string, unknown>
  stdioNames: string[]
}> {
  assertCodexProfileHomeBinding(args)
  const config = args.profile
    ? await readCodexProfileThreadConfig(args.codexHome, args.profile, args.previousHome)
    : null
  const servers = isTomlTable(config?.mcp_servers) ? config.mcp_servers : {}
  const stdioNames = Object.keys(servers).filter((name) => {
    const server = servers[name]
    return isTomlTable(server) && server.command !== undefined
  })
  return { config, servers, stdioNames }
}

/**
 * The settings a Codex chat thread runs with for `profile`. Codex refuses `--profile` on its app
 * server, so a chat sends the profile file as each thread's config, which Codex layers over
 * config.toml as it layers the file for `codex --profile`. A missing file refuses the chat: Codex
 * would otherwise run the thread on its default provider.
 */
export async function readCodexProfileThreadConfig(
  codexHome: string,
  profile: string,
  previousHome?: string
): Promise<Record<string, unknown>> {
  const { config } = await loadCodexProfileThreadConfig(codexHome, profile, previousHome, false)
  return config
}

// The authority signs and verifies in the same process, keeping a private key off the client.
const launchFingerprintKey = randomBytes(32)

export async function codexProfileLaunchFingerprint(
  codexHome: string,
  profile: string,
  previousHome?: string
): Promise<string> {
  const { profileText, accountText } = await loadCodexProfileThreadConfig(
    codexHome,
    profile,
    previousHome,
    true
  )
  return createHmac('sha256', launchFingerprintKey)
    .update(
      JSON.stringify([
        normalizeRuntimePathForLocalPlatform(codexHome, process.platform),
        profile,
        profileText,
        accountText
      ])
    )
    .digest('hex')
}

async function loadCodexProfileThreadConfig(
  codexHome: string,
  profile: string,
  previousHome: string | undefined,
  includeAccountSettings: boolean
): Promise<{ config: Record<string, unknown>; profileText: string; accountText: string | null }> {
  const { config, text: profileText } = await readProfile(codexHome, profile)
  if (previousHome !== undefined) {
    if (
      !previousHome ||
      !isDeepStrictEqual(config, (await readProfile(previousHome, profile)).config)
    ) {
      throw new Error(
        `Cannot resume this chat because Codex profile "${profile}" does not match across accounts. Switch back to the original account or match the profile settings.`
      )
    }
    const [current, previous] = await Promise.all([
      readCodexAccountConfig(codexHome),
      readCodexAccountConfig(previousHome)
    ])
    if (
      !ACCOUNT_PROVIDER_AND_TOOL_SETTINGS.every((key) =>
        matchesUnderProfile(
          current.config[key],
          previous.config[key],
          config[key],
          key === 'features'
        )
      )
    ) {
      throw new Error(
        `Cannot resume this chat because the provider or tool settings for Codex profile "${profile}" do not match across accounts. Switch back to the original account or match the settings in config.toml.`
      )
    }
    return { config, profileText, accountText: current.text }
  }
  const accountText = includeAccountSettings ? (await readCodexAccountConfig(codexHome)).text : null
  return { config, profileText, accountText }
}

const ACCOUNT_PROVIDER_AND_TOOL_SETTINGS = [
  'model',
  'model_provider',
  'model_providers',
  'model_catalog_json',
  'openai_base_url',
  'chatgpt_base_url',
  'oss_provider',
  'mcp_servers',
  'mcp_enterprise_managed_auth',
  'mcp_oauth_credentials_store',
  'tools',
  'web_search',
  'features',
  'apps',
  'plugins',
  'skills',
  'browser_use',
  'computer_use'
] as const

async function readCodexAccountConfig(codexHome: string): Promise<{
  config: Record<string, unknown>
  text: string | null
}> {
  const file = join(codexHome, 'config.toml')
  try {
    const opened = await openLocalRegularFile(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return null
      }
      throw error
    })
    if (!opened) {
      return { config: {}, text: null }
    }
    try {
      const text = await opened.handle.readFile('utf8')
      return { config: parseToml(text), text }
    } finally {
      await opened.handle.close()
    }
  } catch (error) {
    throw new Error(
      `Cannot resume this chat because the Codex account settings could not be read: ${file}.`,
      { cause: error }
    )
  }
}

// Codex recursively overlays tables. Mixed boolean/table feature settings can preserve a lower layer.
function matchesUnderProfile(
  current: unknown,
  previous: unknown,
  profile: unknown,
  featureSettings = false
): boolean {
  if (isDeepStrictEqual(current, previous)) {
    return true
  }
  if (profile === undefined) {
    return false
  }
  if (!isTomlTable(profile)) {
    return true
  }
  const currentTable = isTomlTable(current) ? current : {}
  const previousTable = isTomlTable(previous) ? previous : {}
  return [...new Set([...Object.keys(currentTable), ...Object.keys(previousTable)])].every(
    (key) => {
      const a = Object.hasOwn(currentTable, key) ? currentTable[key] : undefined
      const b = Object.hasOwn(previousTable, key) ? previousTable[key] : undefined
      const overlay = Object.hasOwn(profile, key) ? profile[key] : undefined
      if (
        featureSettings &&
        !isDeepStrictEqual(a, b) &&
        [a, b, overlay].some(isTomlTable) &&
        [a, b, overlay].some((value) => typeof value === 'boolean')
      ) {
        return false
      }
      return matchesUnderProfile(a, b, overlay)
    }
  )
}

async function readProfile(
  codexHome: string,
  profile: string
): Promise<{
  config: Record<string, unknown>
  text: string
}> {
  if (!isCodexProfileName(profile)) {
    throw new Error(codexProfileInvalidMessage(profile))
  }
  const file = join(codexHome, codexProfileFileName(profile))
  const text = await readCodexProfileFile(profile, file)
  await copiedCodexProfileSource(file, text)
  try {
    return { config: parseToml(text), text }
  } catch (error) {
    throw new Error(
      `Codex profile "${profile}" could not be read: ${file} is not valid TOML (${error instanceof Error ? error.message : String(error)}). Orca did not start Codex.`
    )
  }
}

function isTomlTable(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
  )
}

function flattenProfileTable(
  table: Record<string, unknown>,
  prefix: string,
  into: Record<string, unknown>
): void {
  for (const [key, value] of Object.entries(table)) {
    const path = prefix ? `${prefix}.${key}` : key
    const keys = isTomlTable(value) ? Object.keys(value) : []
    // Codex splits an override path on '.', so a table with a dotted key stays whole at its path.
    if (isTomlTable(value) && keys.length > 0 && !keys.some((child) => child.includes('.'))) {
      flattenProfileTable(value, path, into)
    } else {
      into[path] = value
    }
  }
}

function overridePathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`)
}

/** `table` with `value` at `segments`, copying each level so the profile's tables stay as read. */
function withValueAt(
  table: Record<string, unknown>,
  segments: string[],
  value: unknown
): Record<string, unknown> {
  const [segment = '', ...rest] = segments
  const child = table[segment]
  return {
    ...table,
    [segment]: rest.length === 0 ? value : withValueAt(isTomlTable(child) ? child : {}, rest, value)
  }
}

/**
 * The one config a thread opens with: the profile as dotted leaf keys, then Orca's keys. Codex
 * applies the keys in no fixed order and a table replaces what it lands on, so each path keeps one
 * value, Orca's: an Orca key under a profile table sent whole is set inside that table, and any
 * other profile key at, under or above one of Orca's paths is left out.
 */
export function codexProfileConfigUnderOrca(
  profileConfig: Record<string, unknown> | undefined,
  orcaConfig: Record<string, unknown>
): Record<string, unknown> {
  const profileLeaves: Record<string, unknown> = {}
  flattenProfileTable(profileConfig ?? {}, '', profileLeaves)
  const orcaKeys = { ...orcaConfig }
  for (const [orcaPath, value] of Object.entries(orcaConfig)) {
    // Only an empty table or one with a dotted child name is still a table among the leaves.
    const holder = Object.keys(profileLeaves).find(
      (path) =>
        orcaPath.startsWith(`${path}.`) &&
        isTomlTable(profileLeaves[path]) &&
        !Object.keys(orcaConfig).some((other) => path === other || path.startsWith(`${other}.`))
    )
    const holderTable = holder === undefined ? undefined : profileLeaves[holder]
    if (holder !== undefined && isTomlTable(holderTable)) {
      profileLeaves[holder] = withValueAt(
        holderTable,
        orcaPath.slice(holder.length + 1).split('.'),
        value
      )
      delete orcaKeys[orcaPath]
    }
  }
  const orcaPaths = Object.keys(orcaKeys)
  const kept = Object.entries(profileLeaves).filter(
    ([path]) => !orcaPaths.some((orcaPath) => overridePathsOverlap(path, orcaPath))
  )
  return { ...Object.fromEntries(kept), ...orcaKeys }
}
