// A CLI mise installed: its shim runs mise itself, and only mise moves the version it runs.

import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { createAgentCliCachedLookup, type AgentCliCachedLookup } from './agent-cli-cached-lookup'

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
export const isMiseBinary = (path: string): boolean => basename(path) === 'mise'

export function isMiseShim(
  program: string,
  realPath: string,
  env: Record<string, string>
): boolean {
  const shims = env.MISE_SHIMS_DIR ?? (env.MISE_DATA_DIR && join(env.MISE_DATA_DIR, 'shims'))
  return (
    isMiseBinary(realPath) ||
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
  const result = await runProcess({
    program: mise,
    args,
    cwd: homedir(),
    env,
    timeoutMs,
    maxOutputBytes: 1024 * 1024
  }).catch(() => null)
  if (result?.timedOut) {
    throw new Error(`mise ${args[0]} did not answer in ${timeoutMs / 1000} s`)
  }
  return result?.code === 0 ? result : null
}

/** The file a mise shim runs now; null when mise has no active version and runs the next one on PATH. */
export async function miseShimTarget(
  program: string,
  mise: string,
  env: Record<string, string>
): Promise<string | null> {
  const command = basename(program).replace(/\.(?:exe|cmd)$/i, '')
  const path = (await askMise(mise, ['which', command], env, LOCAL_TIMEOUT_MS))?.stdout.trim()
  return path && isAbsolute(path) ? path : null
}

async function ownerOf(
  realPath: string,
  mise: string,
  env: Record<string, string>
): Promise<Owner | null> {
  const answer = await askMise(mise, ['ls', '--json'], env, LOCAL_TIMEOUT_MS)
  if (!answer) {
    throw new Error('mise could not list its tools')
  }
  for (const [name, versions] of Object.entries(toolsSchema.parse(JSON.parse(answer.stdout)))) {
    for (const { version, active, requested_version, install_path } of versions) {
      const directory = await realpath(install_path).catch(() => null)
      if (directory && isPathInsideOrEqual(directory, realPath)) {
        return { name, version, active, requested: requested_version }
      }
    }
  }
  return null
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

type Cached<T> = { fetchValue: () => Promise<T>; lookup: AgentCliCachedLookup<T> }
const owners = new Map<string, Cached<Owner | null>>()
const offers = new Map<string, Cached<string>>()

function cached<T>(
  lookups: Map<string, Cached<T>>,
  key: readonly string[],
  name: string,
  fetchValue: () => Promise<T>
): AgentCliCachedLookup<T> {
  const id = key.join('\n')
  const known = lookups.get(id)
  if (known) {
    // Asks with the environment of this check, not of the first one.
    known.fetchValue = fetchValue
    return known.lookup
  }
  const entry: Cached<T> = {
    fetchValue,
    lookup: createAgentCliCachedLookup(name, () => entry.fetchValue())
  }
  lookups.set(id, entry)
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
  // Keyed by mise's own path too, which moves when Homebrew upgrades it.
  const owner = await cached(owners, [mise, realPath], `mise tool of ${realPath}`, () =>
    ownerOf(realPath, mise, env)
  )({ onDemandTtlMs: OWNER_TTL_MS })
  if (!owner) {
    return null
  }
  return {
    installedVersion: owner.version,
    candidateVersion: async () =>
      owner.active
        ? cached(
            offers,
            [mise, owner.name, owner.version, owner.requested ?? ''],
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
  for (const { lookup } of [...owners.values(), ...offers.values()]) {
    lookup.invalidate()
  }
}
