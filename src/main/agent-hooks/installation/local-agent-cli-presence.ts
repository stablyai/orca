import { homedir } from 'node:os'
import path from 'node:path'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  extractExecutableToken,
  hasPathSeparatorToken,
  isSafeExecutableBasename
} from '../../../shared/agent-launch/installation/managed-agent-command-token'
import type { ManagedAgentHookTarget } from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  getTuiAgentDetectCommands,
  TUI_AGENT_CONFIG
} from '../../../shared/agent-launch/catalog/tui-agent-config'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { normalizePathEntry } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { isRunnableCommandAsync } from '../../../shared/shell/command-resolution/cli-fs-reads'
import {
  hydrateShellPath,
  mergePathSegments
} from '../../startup/shell-environment/hydrate-shell-path'
import { mergePersistedWindowsPathAsync } from '../../pty/environment/windows-environment-path'
import {
  createWindowsAppPathSnapshot,
  readWindowsDiscoveryPath
} from '../../pty/environment/windows-app-path'
import {
  isUnderWindowsDriveMount,
  readGuestWindowsDriveMountsAsync
} from '../../wsl/filesystem/wsl-guest-windows-drive-path'

export type LocalCliPresenceState = 'found' | 'missing' | 'unknown'
type LocalCliPresence =
  | { state: 'found'; executablePath: string }
  | { state: Exclude<LocalCliPresenceState, 'found'> }
export type LocalCliPresenceByAgent<K extends string = AgentHookTarget> = Partial<
  Record<K, LocalCliPresence>
>
type CliPresenceTarget<K extends string> = Omit<ManagedAgentHookTarget, 'agent'> & { agent: K }

type FileProbe = {
  isExecutableFile: (filePath: string) => Promise<boolean>
}

type HydrationResult =
  | { ok: true; segments: string[] }
  | { ok: false; segments: []; failureReason?: string }

type DetectOptions = {
  pathEnv?: string
  platform?: NodeJS.Platform
  pathDelimiter?: string
  pathExt?: string
  fileProbe?: FileProbe
  hydratePath?: () => Promise<HydrationResult>
  shouldHydrateShellPath?: boolean
  homeDir?: string
  /** Windows drive mounts to skip in a WSL guest; defaults to this process's own. */
  guestWindowsDriveMounts?: readonly string[]
}

type CommandOverrideSettings = Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> | null | undefined

const DEFAULT_WINDOWS_EXTENSIONS = ['.COM', '.EXE', '.BAT', '.CMD']
const CANDIDATE_PROBE_CONCURRENCY = 8

function pathApiForPlatform(platform: NodeJS.Platform) {
  return platform === 'win32' ? path.win32 : path.posix
}

function pathEntries(pathEnv: string, delimiter: string, platform: NodeJS.Platform): string[] {
  return [
    ...new Set(
      pathEnv
        .split(delimiter)
        .map((entry) => normalizePathEntry(platform, entry))
        .filter(Boolean)
    )
  ]
}

function windowsPathExts(value: string | undefined): string[] {
  const source = value?.length ? value : DEFAULT_WINDOWS_EXTENSIONS.join(';')
  return [
    ...new Set(
      source
        .split(';')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => (part.startsWith('.') ? part : `.${part}`))
        .map((part) => part.toUpperCase())
    )
  ]
}

function candidateFileNames(
  candidate: string,
  platform: NodeJS.Platform,
  pathExt?: string
): string[] {
  if (platform !== 'win32' || pathApiForPlatform(platform).extname(candidate)) {
    return [candidate]
  }
  return windowsPathExts(pathExt).map((suffix) => `${candidate}${suffix}`)
}

function overrideTokenForAgent(
  settings: CommandOverrideSettings,
  target: Pick<ManagedAgentHookTarget, 'tuiAgent'>,
  platform: NodeJS.Platform
): string | null {
  return extractExecutableToken(settings?.agentCmdOverrides?.[target.tuiAgent], { platform })
}

function expandHomePathToken(token: string, platform: NodeJS.Platform, homeDir: string): string {
  if (token === '~') {
    return homeDir
  }
  if (token.startsWith('~/') || (platform === 'win32' && token.startsWith('~\\'))) {
    return pathApiForPlatform(platform).join(homeDir, token.slice(2))
  }
  return token
}

async function probePathCandidate(
  candidate: string,
  dirs: readonly string[],
  platform: NodeJS.Platform,
  fileProbe: FileProbe,
  pathExt?: string
): Promise<string | null> {
  if (!isSafeExecutableBasename(candidate)) {
    return null
  }
  const fileNames = candidateFileNames(candidate, platform, pathExt)
  const pathApi = pathApiForPlatform(platform)
  for (const dir of dirs) {
    const executablePath = await probeExecutablePath(
      fileNames.map((fileName) => pathApi.join(dir, fileName)),
      fileProbe
    )
    if (executablePath) {
      return executablePath
    }
  }
  return null
}

async function probeExecutablePath(
  filePaths: readonly string[],
  fileProbe: FileProbe
): Promise<string | null> {
  for (const filePath of filePaths) {
    if (await fileProbe.isExecutableFile(filePath)) {
      return filePath
    }
  }
  return null
}

function overrideFilePaths(
  expanded: string,
  platform: NodeJS.Platform,
  pathExt?: string
): string[] {
  const variants = candidateFileNames(expanded, platform, pathExt)
  // Why: PATHEXT variants win (getExecutableNames order), but an extensionless real executable stays detectable.
  return variants.includes(expanded) ? variants : [...variants, expanded]
}

function isPlatformAbsolutePath(candidate: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? path.win32.isAbsolute(candidate) : path.posix.isAbsolute(candidate)
}

async function maybeHydrateShellPath(options: DetectOptions): Promise<void> {
  if (options.shouldHydrateShellPath) {
    await hydrateAgentCliShellPath(options.hydratePath)
  }
}

export async function hydrateAgentCliShellPath(
  hydratePath: () => Promise<HydrationResult> = hydrateShellPath
): Promise<void> {
  try {
    const result = await hydratePath()
    if (result.ok) {
      mergePathSegments(result.segments)
    }
  } catch (error) {
    console.warn('[agent-hooks] Shell PATH hydration failed; using inherited PATH:', error)
  }
}

async function resolveSearchPath(
  options: DetectOptions,
  platform: NodeJS.Platform
): Promise<string> {
  if (options.pathEnv !== undefined) {
    return options.pathEnv
  }
  if (platform !== 'win32') {
    return process.env.PATH ?? ''
  }
  // Why: terminals launch with the registry PATH, so a CLI installed after Orca started runs in a pane but stays invisible to the inherited PATH (#17672).
  const env = createWindowsAppPathSnapshot(process.env)
  try {
    await mergePersistedWindowsPathAsync(env)
  } catch (error) {
    console.warn(
      '[agent-hooks] Persisted Windows PATH refresh failed; using inherited PATH:',
      error
    )
  }
  return readWindowsDiscoveryPath(env, platform) ?? ''
}

async function presenceSearchDirs(
  options: DetectOptions,
  platform: NodeJS.Platform
): Promise<string[]> {
  const delimiter = options.pathDelimiter ?? pathApiForPlatform(platform).delimiter
  const guestMounts = options.guestWindowsDriveMounts ?? (await readGuestWindowsDriveMountsAsync())
  return pathEntries(await resolveSearchPath(options, platform), delimiter, platform).filter(
    (dir) => !isUnderWindowsDriveMount(dir, guestMounts)
  )
}

/** Resolves one command exactly as presence detection does (`~` expanded, same filtered PATH). */
export async function resolveLocalAgentCommand(
  command: string,
  options: DetectOptions = {}
): Promise<string | null> {
  const platform = options.platform ?? process.platform
  const fileProbe = options.fileProbe ?? {
    isExecutableFile: (filePath: string) => isRunnableCommandAsync(platform, filePath)
  }
  if (hasPathSeparatorToken(command)) {
    const expanded = expandHomePathToken(command, platform, options.homeDir ?? homedir())
    return isPlatformAbsolutePath(expanded, platform) &&
      (await fileProbe.isExecutableFile(expanded))
      ? expanded
      : null
  }
  const dirs = await presenceSearchDirs(options, platform)
  return probePathCandidate(command, dirs, platform, fileProbe, options.pathExt)
}

export async function detectLocalManagedAgentCliPresence<K extends string = AgentHookTarget>(
  targets: readonly CliPresenceTarget<K>[],
  settings: CommandOverrideSettings,
  options: DetectOptions = {}
): Promise<LocalCliPresenceByAgent<K>> {
  await maybeHydrateShellPath(options)
  const platform = options.platform ?? process.platform
  const dirs = await presenceSearchDirs(options, platform)
  const homeDir = options.homeDir ?? homedir()
  const fileProbe = options.fileProbe ?? {
    isExecutableFile: (filePath: string) => isRunnableCommandAsync(platform, filePath)
  }
  const candidates = new Set<string>()
  for (const target of targets) {
    for (const candidate of target.executableCandidates) {
      if (!hasPathSeparatorToken(candidate)) {
        candidates.add(candidate)
      }
    }
    const override = overrideTokenForAgent(settings, target, platform)
    if (override && !hasPathSeparatorToken(override)) {
      candidates.add(override)
    }
  }
  // Candidates probe independently; each keeps its own ordered PATH walk so first-match wins.
  const uniqueCandidates = [...candidates]
  const probed = await mapWithConcurrency(uniqueCandidates, CANDIDATE_PROBE_CONCURRENCY, (c) =>
    probePathCandidate(c, dirs, platform, fileProbe, options.pathExt)
  )
  const found = new Map<string, string>()
  for (const [index, executablePath] of probed.entries()) {
    if (executablePath) {
      found.set(uniqueCandidates[index], executablePath)
    }
  }
  const result: LocalCliPresenceByAgent<K> = {}
  for (const target of targets) {
    const override = overrideTokenForAgent(settings, target, platform)
    if (override && hasPathSeparatorToken(override)) {
      const expanded = expandHomePathToken(override, platform, homeDir)
      if (!isPlatformAbsolutePath(expanded, platform)) {
        result[target.agent] = { state: 'unknown' }
        continue
      }
      const executablePath = await probeExecutablePath(
        overrideFilePaths(expanded, platform, options.pathExt),
        fileProbe
      )
      result[target.agent] = executablePath
        ? { state: 'found', executablePath }
        : { state: 'missing' }
      continue
    }
    const targetCandidates = [...target.executableCandidates, ...(override ? [override] : [])]
    const executablePath = targetCandidates
      .map((candidate) => found.get(candidate))
      .find((candidate): candidate is string => candidate !== undefined)
    result[target.agent] = executablePath
      ? { state: 'found', executablePath }
      : { state: 'missing' }
  }
  return result
}

/** Probes TUI agents that have no managed hook target by the same PATH and override rule. */
export function detectLocalTuiAgentCliPresence<K extends TuiAgent>(
  agents: readonly K[],
  settings: CommandOverrideSettings,
  options: DetectOptions = {}
): Promise<LocalCliPresenceByAgent<K>> {
  return detectLocalManagedAgentCliPresence(
    agents.map((agent) => ({
      agent,
      tuiAgent: agent,
      executableCandidates: getTuiAgentDetectCommands(TUI_AGENT_CONFIG[agent])
    })),
    settings,
    options
  )
}
