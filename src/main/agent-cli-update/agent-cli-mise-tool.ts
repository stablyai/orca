// A CLI mise installed: its shim runs mise itself, and only mise moves the version it runs.

import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison
} from '../../shared/file-access/cross-platform-path'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { createAgentCliCachedLookup, type AgentCliCachedLookup } from './agent-cli-cached-lookup'
import { windowsDiscovery } from '../worker-thread-child-process/windows-discovery'
import {
  getStampedLookup,
  lookupMiseOwner,
  miseConfigStamp,
  miseEnvKey,
  refreshStampedLookup,
  shimTargetStamp,
  statStamp,
  type StampedLookupEntry
} from './agent-cli-mise-cache'

export type MiseTool = {
  installedVersion: string
  /** Null while mise can't reach the tool's releases, or runs another version from the home folder. */
  candidateVersion: (installed: string) => Promise<string | null>
  upgradeCommand: string
  /** The command replaces the exact version the user pinned. */
  overridesPin?: boolean
}

const LOCAL_TIMEOUT_MS = 5_000
// Reads the tool's releases over the network, with mise's own retries.
const RELEASES_TIMEOUT_MS = 15_000
// `mise ls` is local and quick, and a config edit changes what it says.
const OWNER_TTL_MS = 60_000

const toolsSchema = lazyZodSchema(() =>
  z.record(
    z.string(),
    z.array(
      z.object({
        version: z.string(),
        install_path: z.string(),
        requested_version: z.string().optional(),
        active: z.boolean().default(true)
      })
    )
  )
)
const outdatedSchema = lazyZodSchema(() => z.record(z.string(), z.object({ latest: z.string() })))

// mise links its shims to its own binary, and on Windows writes .exe or .cmd files.
export const isMiseBinary = (path: string, platform: NodeJS.Platform = process.platform): boolean =>
  platform === 'win32' ? /^mise(?:\.exe)?$/i.test(basename(path)) : basename(path) === 'mise'

export function isMiseShim(
  program: string,
  realPath: string,
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): boolean {
  const dataDir = readEnvironmentVariable(env, 'MISE_DATA_DIR', platform)
  const shims =
    readEnvironmentVariable(env, 'MISE_SHIMS_DIR', platform) ?? (dataDir && join(dataDir, 'shims'))
  return (
    isMiseBinary(realPath, platform) ||
    /[/\\]mise[/\\]shims[/\\][^/\\]+$/i.test(program) ||
    Boolean(shims && isPathInsideOrEqual(shims, program))
  )
}

type Owner = {
  name: string
  version: string
  /** Selected by the config read from the home folder. */
  active: boolean
  /** What the config asks for: an exact version, a range such as `2`, or `latest`. */
  requested?: string
}

type InventoryExtra = {
  /** Normalized paths confirmed absent from mise, mapped to timestamp so misses survive rereads for other paths. */
  missed: Map<string, number>
}

// Cheap gate before asking mise. What npm put under Node is npm's; asdf shares the `installs` layout,
// and mise then doesn't list the file.
const TOOL_INSTALL =
  /[/\\](?:installs[/\\](?!node(?:js)?[/\\])[^/\\]+|http-tarballs)[/\\][^/\\]+[/\\]/

async function askMise(
  mise: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs: number
): Promise<{ stdout: string; stderr: string } | null> {
  // Run from the home folder, as the version check is, so both read the same mise config.
  const spec = { program: mise, args, cwd: homedir(), env, timeoutMs, maxOutputBytes: 1024 * 1024 }
  const result = await (windowsDiscovery?.runVersion ?? runProcess)(spec).catch((error: unknown) =>
    windowsDiscovery?.abandoned(error)
      ? { timedOut: true, code: null, stdout: '', stderr: '' }
      : null
  )
  if (result?.timedOut) {
    throw new Error(`mise ${args[0]} did not answer in ${timeoutMs / 1000} s`)
  }
  return result?.code === 0 ? result : null
}

type ShimTargetExtra = {
  targetStamp: string | null
  lastError: Error | null
}
type Cached<T> = { fetchValue: () => Promise<T>; lookup: AgentCliCachedLookup<T> }

const shimTargets = new Map<string, StampedLookupEntry<string | null, ShimTargetExtra>>()
const inventories = new Map<string, StampedLookupEntry<Map<string, Owner>, InventoryExtra>>()
const offers = new Map<string, Cached<string>>()

/** The file a mise shim runs now; null when mise has no active version and runs the next one on PATH. */
export async function miseShimTarget(
  program: string,
  mise: string,
  env: Record<string, string>
): Promise<string | null> {
  if (!isAbsolute(mise)) {
    return null
  }
  const envKey = miseEnvKey(env)
  const key = [mise, envKey, program].join('\n')
  const [shimInfo, configStamp] = await Promise.all([
    statStamp(program, true),
    miseConfigStamp(env, envKey)
  ])
  const command = basename(program).replace(/\.(?:exe|cmd)$/i, '')
  const entry = getStampedLookup(
    shimTargets,
    key,
    `${shimInfo}\0${configStamp}`,
    `mise shim ${program}`,
    (): ShimTargetExtra => ({ targetStamp: null, lastError: null }),
    (targetEntry) => async () => {
      try {
        const path = (await askMise(mise, ['which', command], env, LOCAL_TIMEOUT_MS))?.stdout.trim()
        const resolved = path && isAbsolute(path) ? path : null
        targetEntry.extra.targetStamp = resolved ? await shimTargetStamp(resolved) : null
        targetEntry.extra.lastError = null
        return resolved
      } catch (error) {
        targetEntry.extra.lastError = error instanceof Error ? error : new Error(String(error))
        // Evict failed entry so the next check retries immediately once mise recovers.
        if (shimTargets.get(key) === targetEntry) {
          shimTargets.delete(key)
        }
        throw error
      }
    }
  )
  const before = entry.fetches
  let target = await entry.lookup({ onDemandTtlMs: OWNER_TTL_MS })
  if (entry.fetches === before && target && !entry.extra.lastError) {
    const currentTargetStamp = await shimTargetStamp(target)
    if (!currentTargetStamp || currentTargetStamp !== entry.extra.targetStamp) {
      target = await refreshStampedLookup(entry, OWNER_TTL_MS, () => {
        inventories.get([mise, envKey].join('\n'))?.lookup.invalidate()
      })
    }
  }
  // Never fall back to the mise binary or a stale pre-upgrade target on a timeout.
  if (entry.extra.lastError) {
    throw entry.extra.lastError
  }
  return target
}

async function listMiseTools(
  mise: string,
  env: Record<string, string>
): Promise<Map<string, Owner>> {
  const answer = await askMise(mise, ['ls', '--json'], env, LOCAL_TIMEOUT_MS)
  if (!answer) {
    throw new Error('mise could not list its tools')
  }
  const parsed = toolsSchema.parse(JSON.parse(answer.stdout))
  const uniquePaths = new Set<string>()
  for (const versions of Object.values(parsed)) {
    for (const { install_path } of versions) {
      uniquePaths.add(install_path)
    }
  }
  const resolved = new Map<string, string | null>()
  await Promise.all(
    [...uniquePaths].map(async (installPath) => {
      resolved.set(installPath, await realpath(installPath).catch(() => null))
    })
  )
  const byDir = new Map<string, Owner>()
  for (const [name, versions] of Object.entries(parsed)) {
    for (const { version, active, requested_version, install_path } of versions) {
      const directory = resolved.get(install_path)
      if (!directory) {
        continue
      }
      const key = normalizeRuntimePathForComparison(directory)
      if (!byDir.has(key)) {
        byDir.set(key, { name, version, active, requested: requested_version })
      }
    }
  }
  return byDir
}

const isPinned = ({ requested, version }: Owner): boolean => requested === version

// Moves a tool as far as the user's config allows. A range such as `2` or `latest` is kept, while an
// exact pin, which plain `mise upgrade` never moves, is bumped.
const bump = (owner: Owner): string[] => (isPinned(owner) ? ['--bump'] : [])

// mise applies the user's release-age setting here as in `upgrade`, so this is what that installs.
async function newestOffered(
  owner: Owner,
  mise: string,
  env: Record<string, string>
): Promise<string> {
  const args = ['outdated', ...bump(owner), '--json', owner.name]
  // Offline, mise still exits 0 with `{}`, its answer for an up-to-date tool; only warnings differ.
  const warnings = { MISE_QUIET: '0', MISE_SILENT: '0', MISE_LOG_LEVEL: 'warn' }
  const answer = await askMise(mise, args, { ...env, ...warnings }, RELEASES_TIMEOUT_MS)
  const latest = answer && outdatedSchema.parse(JSON.parse(answer.stdout))[owner.name]?.latest
  if (!answer || (!latest && /could not check|\bWARN\b.*\berror\b/i.test(answer.stderr))) {
    throw new Error(`mise could not check ${owner.name}`)
  }
  return latest ?? owner.version
}

const shellWord = (name: string): string => (/^[\w:@./+-]+$/.test(name) ? name : `'${name}'`)

// Run from the home folder, where the offer was read: a project may pin the tool itself. cmd.exe
// doesn't expand `~`.
const upgradeCommand = (owner: Owner): string =>
  [
    'mise -C',
    process.platform === 'win32' ? `"${homedir()}"` : '~',
    'upgrade',
    ...bump(owner),
    shellWord(owner.name)
  ].join(' ')

function cachedOffer(
  key: readonly string[],
  name: string,
  fetchValue: () => Promise<string>
): AgentCliCachedLookup<string> {
  const id = key.join('\n')
  const known = offers.get(id)
  if (known) {
    known.fetchValue = fetchValue
    return known.lookup
  }
  const entry: Cached<string> = {
    fetchValue,
    lookup: createAgentCliCachedLookup(name, () => entry.fetchValue())
  }
  offers.set(id, entry)
  return entry.lookup
}

/** The mise tool holding this file; null also when mise can't say, as for any install it doesn't own. */
export async function miseToolFor(
  realPath: string,
  findMise: () => Promise<string>,
  env: Record<string, string>
): Promise<MiseTool | null> {
  if (!TOOL_INSTALL.test(realPath)) {
    return null
  }
  const mise = await findMise()
  if (!isAbsolute(mise)) {
    return null
  }
  const envKey = miseEnvKey(env)
  // One shared `mise ls --json` per mise binary + env scope (path moves on Homebrew upgrade).
  const entry = getStampedLookup(
    inventories,
    [mise, envKey].join('\n'),
    await miseConfigStamp(env, envKey),
    `mise tools from ${mise}`,
    (): InventoryExtra => ({ missed: new Map() }),
    () => () => listMiseTools(mise, env)
  )
  const before = entry.fetches
  const byDir = await entry.lookup({ onDemandTtlMs: OWNER_TTL_MS })
  if (!byDir) {
    return null
  }
  let owner = lookupMiseOwner(byDir, realPath)
  if (!owner) {
    const normPath = normalizeRuntimePathForComparison(realPath)
    const now = Date.now()
    const missedAt = entry.extra.missed.get(normPath)
    const freshMiss = missedAt !== undefined && now >= missedAt && now - missedAt < OWNER_TTL_MS
    if (entry.fetches !== before) {
      entry.extra.missed.set(normPath, now)
    } else if (!freshMiss) {
      // A newly upgraded install path isn't in the cached inventory yet; reread once.
      const fresh = await refreshStampedLookup(entry, OWNER_TTL_MS)
      owner = fresh ? lookupMiseOwner(fresh, realPath) : null
      if (!owner && fresh) {
        entry.extra.missed.set(normPath, Date.now())
      }
    }
  }
  if (!owner) {
    return null
  }
  return {
    installedVersion: owner.version,
    candidateVersion: async () =>
      owner.active
        ? cachedOffer(
            [mise, envKey, owner.name, owner.version, owner.requested ?? ''],
            `mise ${owner.name} release`,
            () => newestOffered(owner, mise, env)
          )()
        : null,
    upgradeCommand: upgradeCommand(owner),
    overridesPin: isPinned(owner)
  }
}

/** A forced release refresh also asks mise again. */
export function invalidateMiseTools(): void {
  for (const entry of inventories.values()) {
    entry.extra.missed.clear()
  }
  for (const { lookup } of [...shimTargets.values(), ...inventories.values(), ...offers.values()]) {
    lookup.invalidate()
  }
}
