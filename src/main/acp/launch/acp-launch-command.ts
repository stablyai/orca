// Which program an ACP chat runs: its Command setting, Orca's managed release, PATH, or a host backend.

import { delimiter, isAbsolute } from 'node:path'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { resolveCliCommandAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { resolveActiveAgentCommandCandidate } from '../../../shared/shell/command-resolution/version-manager-shims'
import { homedir } from 'node:os'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { resolveCliCommand } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { hasExplicitTuiLaunchCommand } from '../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import {
  resolveStructuredAgentCommand,
  resolveStructuredAgentCommandAsync,
  type StructuredAgentCommand,
  type StructuredAgentCommandSettings
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  copyBesidePinnedMembers,
  resolveInstalledRuntimeRelease
} from '../../node-runtime/managed-runtime-release'
import {
  copyBesidePinnedMembersAsync,
  resolveInstalledRuntimeReleaseAsync
} from '../../node-runtime/managed-runtime-release-async'
import {
  isUnderWindowsDriveMount,
  isWslGuestProcessAsync,
  readGuestWindowsDriveMountsAsync,
  withoutWindowsDriveMountDirs
} from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { STRUCTURED_CHILD_ENV_TO_DELETE } from '../../runtime/agent-session/environment/structured-session-child-env'
import type {
  AcpHostBackendInput,
  AcpHostBackendSettings,
  AcpLaunchSpec
} from './acp-launch-contract'

/** Prefer explicit commands, then managed releases, then complete pinned copies on PATH. */
export function resolveAcpLaunchCommand(
  spec: AcpLaunchSpec,
  env: Readonly<Record<string, string>>,
  options: {
    commandSettings?: StructuredAgentCommandSettings
    resolveCommand?: typeof resolveCliCommand
    homePath?: string
    dataDirectory: string | null
  }
): StructuredAgentCommand & { version?: string } {
  const homePath = env.HOME ?? env.USERPROFILE ?? options.homePath ?? homedir()
  const pathEnv = [env.PATH ?? env.Path, ...spec.installDirectories({ env, homePath })]
    .filter((entry): entry is string => Boolean(entry))
    .join(delimiter)
  const settings = spec.ignoreAgentCommandSetting ? {} : (options.commandSettings ?? {})
  const resolve = (searchPath: string) =>
    resolveStructuredAgentCommand(
      spec.agent,
      settings,
      { pathEnv: searchPath, homePath },
      {
        command: spec.command,
        ...(options.resolveCommand ? { resolve: options.resolveCommand } : {})
      }
    )
  const { managedRuntime } = spec
  if (!managedRuntime || hasExplicitTuiLaunchCommand(settings, spec.agent)) {
    return resolve(pathEnv)
  }
  const pin = managedRuntime.pin()
  const root = options.dataDirectory && managedRuntime.root(options.dataDirectory)
  const release = root ? resolveInstalledRuntimeRelease(root, pin).release : null
  if (release) {
    return { ...resolve(release.folder), version: release.version }
  }
  const { command } = resolve(pathEnv)
  const pinned = command !== spec.command && copyBesidePinnedMembers(command, pin)
  return { command: pinned || spec.command, prefixArgs: [] }
}

/** Async counterpart to resolveAcpLaunchCommand, keeping PATH probes off the main thread. */
export async function resolveAcpLaunchCommandAsync(
  spec: AcpLaunchSpec,
  env: Readonly<Record<string, string>>,
  options: {
    commandSettings?: StructuredAgentCommandSettings
    resolveCommand?: typeof resolveCliCommandAsync
    homePath?: string
    dataDirectory: string | null
  }
): Promise<StructuredAgentCommand & { version?: string }> {
  const homePath = env.HOME ?? env.USERPROFILE ?? options.homePath ?? homedir()
  const pathEnv = [env.PATH ?? env.Path, ...spec.installDirectories({ env, homePath })]
    .filter((entry): entry is string => Boolean(entry))
    .join(delimiter)
  const settings = spec.ignoreAgentCommandSetting ? {} : (options.commandSettings ?? {})
  const resolve = (searchPath: string) =>
    resolveStructuredAgentCommandAsync(
      spec.agent,
      settings,
      { pathEnv: searchPath, homePath },
      {
        command: spec.command,
        ...(options.resolveCommand ? { resolve: options.resolveCommand } : {})
      }
    )
  const { managedRuntime } = spec
  if (!managedRuntime || hasExplicitTuiLaunchCommand(settings, spec.agent)) {
    return resolve(pathEnv)
  }
  const pin = managedRuntime.pin()
  const root = options.dataDirectory && managedRuntime.root(options.dataDirectory)
  const release = root ? (await resolveInstalledRuntimeReleaseAsync(root, pin)).release : null
  if (release) {
    return { ...(await resolve(release.folder)), version: release.version }
  }
  const { command } = await resolve(pathEnv)
  const pinned = command !== spec.command && (await copyBesidePinnedMembersAsync(command, pin))
  return { command: pinned || spec.command, prefixArgs: [] }
}

/** Chats whose account home a host backend pins launch with its spec. */
export function acpLaunchSpecForAccount(
  spec: AcpLaunchSpec,
  home: AgentSessionAccountHome
): AcpLaunchSpec {
  const backend = spec.hostBackend
  return backend?.pins(home) ? (backend.specFor?.(home) ?? backend.spec) : spec
}

// Model catalogs reuse the answer as long as the host check itself does (RECHECK_MS).
const CATALOG_SELECTION_MS = 5 * 60_000
const catalogSelections = new Map<
  string,
  { key: string; at: number; home: Promise<AgentSessionAccountHome | null> }
>()

/** The host answer for model catalogs; opening a picker reuses a recent one instead of probing. */
export function selectAcpHostAccountHomeForCatalog(
  spec: AcpLaunchSpec,
  shellEnv: Readonly<Record<string, string>>,
  stateDirectory: string,
  settings: AcpHostBackendSettings,
  now = Date.now()
): Promise<AgentSessionAccountHome | null> {
  const key = JSON.stringify([
    stateDirectory,
    settings,
    spec.hostBackend?.selectionRevision?.(),
    shellEnv.PATH ?? shellEnv.Path,
    shellEnv.HOME ?? shellEnv.USERPROFILE
  ])
  const remembered = catalogSelections.get(spec.agent)
  if (remembered?.key === key && now - remembered.at < CATALOG_SELECTION_MS) {
    return remembered.home
  }
  const home = selectAcpHostAccountHome(spec, shellEnv, stateDirectory, settings)
  catalogSelections.set(spec.agent, { key, at: now, home })
  return home
}

const WINDOWS_DRIVE_MOUNT = /^\/mnt\/[a-z]\//i

function stripWslDriveMountDirs(
  pathValue: string | null,
  guestMounts: readonly string[],
  isWslGuest: boolean
): string | null {
  if (guestMounts.length > 0) {
    const value = pathValue ?? process.env.PATH ?? null
    return value === null ? null : withoutWindowsDriveMountDirs(value, guestMounts)
  }
  if (!isWslGuest) {
    return pathValue
  }
  const value = pathValue ?? process.env.PATH ?? null
  if (value === null) {
    return null
  }
  return value
    .split(delimiter)
    .filter((dir) => !WINDOWS_DRIVE_MOUNT.test(`${dir.replace(/\/+$/, '')}/`))
    .join(delimiter)
}

const isWindowsDriveCopy = (p: string, guestMounts: readonly string[], isWslGuest: boolean) =>
  guestMounts.length > 0
    ? isUnderWindowsDriveMount(p, guestMounts)
    : isWslGuest && WINDOWS_DRIVE_MOUNT.test(`${p}/`)
const wslSearch = (path: string | null, guestMounts: readonly string[], isWslGuest: boolean) => ({
  pathEnv: stripWslDriveMountDirs(path, guestMounts, isWslGuest),
  ...(isWslGuest
    ? { installDirAllowed: (d: string) => !isWindowsDriveCopy(d, guestMounts, true) }
    : {})
})

/** `command` on PATH or in its installers' folders, found without blocking; null when absent. A
 *  WSL host can't run a Windows-drive copy, so that copy doesn't count. */
export async function findHostProgram(
  command: string,
  env: Readonly<Record<string, string>>,
  installDirectories: readonly string[],
  options?: {
    guestWindowsDriveMounts?: readonly string[]
    isWslGuest?: boolean
    resolveCommand?: typeof resolveCliCommandAsync
  }
): Promise<string | null> {
  const homePath = env.HOME ?? env.USERPROFILE
  const path = env.PATH ?? env.Path ?? null
  const combinedPath =
    installDirectories.length > 0
      ? [path, ...installDirectories].filter(Boolean).join(delimiter)
      : path
  const guestMounts = options?.guestWindowsDriveMounts ?? (await readGuestWindowsDriveMountsAsync())
  const isWslGuest =
    options?.isWslGuest ?? (guestMounts.length > 0 || (await isWslGuestProcessAsync(env)))
  const resolve = options?.resolveCommand ?? resolveCliCommandAsync
  const resolved = await resolve(command, {
    pathEnv: stripWslDriveMountDirs(combinedPath, guestMounts, isWslGuest),
    ...(homePath ? { homePath } : {})
  })
  if (!isAbsolute(resolved) || isWindowsDriveCopy(resolved, guestMounts, isWslGuest)) {
    return null
  }
  const candidate = await resolveActiveAgentCommandCandidate(resolved, {
    env,
    cwd: homePath ?? homedir(),
    ...wslSearch(combinedPath, guestMounts, isWslGuest)
  })
  return candidate && !isWindowsDriveCopy(candidate, guestMounts, isWslGuest) ? candidate : null
}

/** True when a resolved ACP command is an active external (non-managed) executable. */
export async function isExternalAcpCommandActive(
  spec: AcpLaunchSpec,
  command: string,
  managedRoot: string,
  env: Readonly<Record<string, string>>,
  commandSettings: StructuredAgentCommandSettings
): Promise<boolean> {
  if (command === spec.command || isPathInsideOrEqual(managedRoot, command)) {
    return false
  }
  const allowFallbackSearch =
    spec.ignoreAgentCommandSetting || !hasExplicitTuiLaunchCommand(commandSettings, spec.agent)
  const homePath = env.HOME ?? env.USERPROFILE ?? homedir()
  const guestMounts = await readGuestWindowsDriveMountsAsync()
  const isWslGuest = guestMounts.length > 0 || (await isWslGuestProcessAsync(env))
  const searchPath = [env.PATH ?? env.Path, ...spec.installDirectories({ env, homePath })]
    .filter(Boolean)
    .join(delimiter)
  const resolved = await resolveActiveAgentCommandCandidate(command, {
    env,
    cwd: homePath,
    allowFallbackSearch,
    ...wslSearch(searchPath || null, guestMounts, isWslGuest)
  })
  return (
    resolved !== null &&
    !isPathInsideOrEqual(managedRoot, resolved) &&
    !isWindowsDriveCopy(resolved, guestMounts, isWslGuest)
  )
}

/** `startsProgram`: someone is using the agent, so answering may start its program. */
export type AcpHostQuestion = { startsProgram?: boolean; inherited?: NodeJS.ProcessEnv }

/** What the host backend weighs for a new chat; its command is bare when nothing resolves. */
export async function acpHostBackendInput(
  spec: AcpLaunchSpec,
  shellEnv: Readonly<Record<string, string>>,
  stateDirectory: string,
  settings: AcpHostBackendSettings,
  { startsProgram = false, inherited = process.env }: AcpHostQuestion = {}
): Promise<AcpHostBackendInput | null> {
  const backend = spec.hostBackend
  if (!backend) {
    return null
  }
  const env = { ...shellEnv }
  const envToDelete = [
    ...STRUCTURED_CHILD_ENV_TO_DELETE,
    ...(backend.spec.scrubEnvironment?.(env, inherited) ?? [])
  ]
  Object.assign(env, backend.spec.env)
  const homePath = env.HOME ?? env.USERPROFILE ?? homedir()
  const { command } = backend.spec
  const found = await findHostProgram(
    command,
    env,
    backend.spec.installDirectories({ env, homePath })
  )
  return {
    command: found ?? command,
    env,
    envToDelete,
    homePath,
    stateDirectory,
    shellEnv,
    settings,
    startsProgram
  }
}

/** The account home pinning a new chat to the compatible host program `env` finds, or null. */
export async function selectAcpHostAccountHome(
  spec: AcpLaunchSpec,
  shellEnv: Readonly<Record<string, string>>,
  stateDirectory: string,
  settings: AcpHostBackendSettings,
  question: AcpHostQuestion = {}
): Promise<AgentSessionAccountHome | null> {
  const input = await acpHostBackendInput(spec, shellEnv, stateDirectory, settings, question)
  // A backend may pin new chats to a program not installed yet, so a later install lands where they run.
  return input && spec.hostBackend ? spec.hostBackend.select(input) : null
}

/** Whether new chats would start on a host program that is here now. */
export async function acpHostProgramTakesNewChats(
  spec: AcpLaunchSpec,
  shellEnv: Readonly<Record<string, string>>,
  stateDirectory: string,
  settings: AcpHostBackendSettings
): Promise<boolean> {
  const input = await acpHostBackendInput(spec, shellEnv, stateDirectory, settings)
  return Boolean(
    input && spec.hostBackend && isAbsolute(input.command) && (await spec.hostBackend.select(input))
  )
}
