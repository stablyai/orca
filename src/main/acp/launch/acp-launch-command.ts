// Which program an ACP chat runs: its Command setting, Orca's managed release, PATH, or a host backend.

import { readlink, realpath } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, resolve as resolvePath } from 'node:path'
import { resolveCliCommandAsync } from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import { homedir } from 'node:os'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { resolveCliCommand } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { hasExplicitTuiLaunchCommand } from '#shared/agent-launch/startup/tui-agent-launch-command-override'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  resolveStructuredAgentCommandAsync,
  type StructuredAgentCommand,
  type StructuredAgentCommandSettings
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { isAgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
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
import {
  inheritWindowsDiscoveryPath,
  readWindowsDiscoveryPath
} from '../../pty/environment/windows-app-path'
import { assertNotAntigravityIde, resolvePastNamesakes } from './acp-launch-namesakes'
import type {
  AcpHostBackendInput,
  AcpHostBackendSettings,
  AcpLaunchSpec
} from './acp-launch-contract'

const withCommandSettingArgs = (spec: AcpLaunchSpec, resolved: StructuredAgentCommand) =>
  spec.commandSettingArgs
    ? { ...resolved, prefixArgs: spec.commandSettingArgs(resolved.prefixArgs) }
    : resolved

const acpSearchPath = (
  spec: AcpLaunchSpec,
  env: Readonly<Record<string, string>>,
  homePath: string
): string =>
  [
    readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path,
    ...spec.installDirectories({ env, homePath })
  ]
    .filter((entry): entry is string => Boolean(entry))
    .join(delimiter)

/** Prefer explicit commands, then managed releases, then complete pinned copies on PATH; the stock name passes over a namesake. */
export async function resolveAcpLaunchCommand(
  spec: AcpLaunchSpec,
  env: Readonly<Record<string, string>>,
  options: {
    commandSettings?: StructuredAgentCommandSettings
    resolveCommand?: typeof resolveCliCommand | typeof resolveCliCommandAsync
    homePath?: string
    dataDirectory: string | null
    operation?: { signal?: AbortSignal }
  }
): Promise<StructuredAgentCommand & { version?: string }> {
  const homePath = env.HOME ?? env.USERPROFILE ?? options.homePath ?? homedir()
  const pathEnv = acpSearchPath(spec, env, homePath)
  const settings = spec.ignoreAgentCommandSetting ? {} : (options.commandSettings ?? {})
  // Launch tests inject a synchronous lookup; the walk awaits either kind.
  const { resolveCommand } = options
  const lookup: typeof resolveCliCommandAsync | undefined =
    resolveCommand && (async (...asked) => resolveCommand(...asked))
  const stock = { command: spec.command, ...(lookup ? { resolve: lookup } : {}) }
  const resolve = async (searchPath: string, installDirAllowed?: (dir: string) => boolean) =>
    withCommandSettingArgs(
      spec,
      await resolveStructuredAgentCommandAsync(
        spec.agent,
        settings,
        { pathEnv: searchPath, homePath, ...(installDirAllowed ? { installDirAllowed } : {}) },
        stock
      )
    )
  const { managedRuntime } = spec
  const explicit = isTuiAgent(spec.agent) && hasExplicitTuiLaunchCommand(settings, spec.agent)
  if (!managedRuntime || explicit) {
    // A Command setting names the user's own program; only the stock name has namesakes.
    if (spec.refusedVersionIsAnotherProgram && !explicit) {
      return resolvePastNamesakes(
        spec,
        { env, cwd: homePath, signal: options.operation?.signal },
        pathEnv,
        resolve
      )
    }
    const found = await resolve(pathEnv)
    await assertNotAntigravityIde(found.command, pathEnv)
    // A bare name back means nothing was found; a relative PATH hit is still the user's install.
    if (!explicit && found.command === spec.command) {
      const launch = await spec.fallbackLaunchCommand?.({ env, homePath })
      if (launch) {
        return withCommandSettingArgs(spec, launch)
      }
    }
    return found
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

/** Specializes `spec` against the real paths of the program and its script arguments, so symlinks
 *  to app-bundled CLIs still match. */
export async function resolveAcpLaunchSpecForCommand(
  spec: AcpLaunchSpec,
  command: string,
  prefixArgs: readonly string[] = []
): Promise<AcpLaunchSpec> {
  if (!spec.specForCommand) {
    return spec
  }
  const hasPath = (value: string): boolean => isAbsolute(value) || /[\\/]/.test(value)
  const isPathArg = (arg: string): boolean => !arg.startsWith('-') && hasPath(arg)
  const real = (path: string): Promise<string> => realpath(path).catch(() => path)
  const [target, args] = await Promise.all([
    hasPath(command) ? real(command) : Promise.resolve(command),
    Promise.all(prefixArgs.map((arg) => (isPathArg(arg) ? real(arg) : Promise.resolve(arg))))
  ])
  if (!hasPath(target) && !args.some(isPathArg)) {
    return spec
  }
  const canonical = spec.specForCommand(target, args)
  const moved = target !== command || args.some((arg, index) => arg !== prefixArgs[index])
  if (canonical !== spec || !moved) {
    return canonical
  }
  // A symlinked install folder can resolve to a name the bundle isn't known by.
  const original = spec.specForCommand(command, prefixArgs)
  if (original !== spec) {
    return original
  }
  // A link to the program inside a linked install folder names the bundle only one hop along.
  const hop = (path: string): Promise<string> =>
    readlink(path).then(
      (link) => resolvePath(dirname(path), link),
      () => path
    )
  const [hopTarget, hopArgs] = await Promise.all([
    hasPath(command) ? hop(command) : Promise.resolve(command),
    Promise.all(prefixArgs.map((arg) => (isPathArg(arg) ? hop(arg) : Promise.resolve(arg))))
  ])
  const hopped =
    (hopTarget !== command && hopTarget !== target) ||
    hopArgs.some((arg, index) => arg !== prefixArgs[index] && arg !== args[index])
  return hopped ? spec.specForCommand(hopTarget, hopArgs) : spec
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
  const pathEnv = readWindowsDiscoveryPath(shellEnv) ?? shellEnv.PATH ?? shellEnv.Path
  const homeEnv = shellEnv.HOME ?? shellEnv.USERPROFILE
  const key = JSON.stringify([
    stateDirectory,
    settings,
    spec.hostBackend?.selectionRevision?.(),
    pathEnv,
    homeEnv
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
  const path = readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path ?? null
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
  if (!isAbsolute(resolved)) {
    return null
  }
  if (guestMounts.length > 0) {
    return isUnderWindowsDriveMount(resolved, guestMounts) ? null : resolved
  }
  return isWslGuest && WINDOWS_DRIVE_MOUNT.test(resolved) ? null : resolved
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
  inheritWindowsDiscoveryPath(shellEnv, env)
  const envToDelete = [
    ...STRUCTURED_CHILD_ENV_TO_DELETE,
    ...(backend.spec.scrubEnvironment?.(env, inherited) ?? [])
  ]
  Object.assign(env, backend.spec.env)
  const homePath = env.HOME ?? env.USERPROFILE ?? homedir()
  const { command } = backend.spec
  let resolvedCommand = command
  let prefixArgs: string[] = []
  let commandResolutionError: Error | undefined
  const explicitCommand =
    !backend.spec.ignoreAgentCommandSetting &&
    isTuiAgent(backend.spec.agent) &&
    hasExplicitTuiLaunchCommand(settings, backend.spec.agent)
  if (explicitCommand) {
    try {
      const resolved = await resolveAcpLaunchCommand(backend.spec, env, {
        commandSettings: settings,
        homePath,
        dataDirectory: null
      })
      resolvedCommand = resolved.command
      prefixArgs = resolved.prefixArgs
    } catch (error) {
      if (!isAgentSessionPreSpawnError(error)) {
        throw error
      }
      commandResolutionError = error
    }
  } else {
    const found = await findHostProgram(
      command,
      env,
      backend.spec.installDirectories({ env, homePath })
    )
    resolvedCommand = found ?? command
  }
  return {
    command: resolvedCommand,
    ...(prefixArgs.length > 0 ? { prefixArgs } : {}),
    ...(explicitCommand ? { explicitCommand: true } : {}),
    ...(commandResolutionError ? { commandResolutionError } : {}),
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
