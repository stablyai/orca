// The user's own agent CLI on this host, as a new chat finds it; never Orca's copy.

import { access, readFile, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, delimiter, isAbsolute, join, win32 } from 'node:path'
import { parseWindowsCmdShim } from '@orca/process-host/windows-cmd-shim-resolution'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { hasExplicitTuiLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { isCodexAppFallback } from '../../shared/shell/command-resolution/codex-app-launcher'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { installedManagedAgentCommand } from '../managed-agent-cli/managed-agent-cli-registry'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  type LaunchEnvironmentSettings
} from '../runtime/agent-session/launch/structured-agent-launch-support'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'

export type AgentCliUpdateSettings = LaunchEnvironmentSettings &
  Partial<
    Pick<
      GlobalSettings,
      'agentCmdOverrides' | 'disabledTuiAgents' | 'checkAgentCliUpdates' | 'agentCliUpdateMode'
    >
  >

export type OwnAgentCli = {
  program: string
  /** The installed file behind any PATH link, which says how it was installed. */
  realPath: string
  env: Record<string, string>
  /** The command name the user types. */
  command: string
  /** Read as a chat's version check reads it. */
  version: { prefixArgs: readonly string[]; env: Record<string, string> }
  /** npm package and whether the current user can replace it. */
  npmPackage?: { packageName: string; directory: string; writable: boolean }
}

// A WSL host can't run a Windows-drive copy, so it isn't the user's own install there.
const WINDOWS_DRIVE_MOUNT = /^\/mnt\/[a-z]\//i

// A package manager's .cmd shim names the file it runs; a hand-written wrapper is the installed file itself.
async function installedFile(program: string): Promise<string | null> {
  const realPath = await realpath(program).catch(() => null)
  if (!realPath || !/\.cmd$/i.test(realPath)) {
    return realPath
  }
  const shim = parseWindowsCmdShim(await readFile(realPath, 'utf8').catch(() => ''))
  if (!shim) {
    return realPath
  }
  return win32.resolve(win32.dirname(realPath), shim.kind === 'node' ? shim.script : shim.target)
}

export async function findOwnAgentCli(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings
): Promise<OwnAgentCli | null> {
  const spec = acpLaunchSpecFor(agent)
  // A Command setting may name a wrapper, which has no update of its own; chats that ignore it
  // still run the stock CLI.
  if (!spec?.ignoreAgentCommandSetting && hasExplicitTuiLaunchCommand(settings, agent)) {
    return null
  }
  const env = await resolveHostStructuredAgentLaunchEnvironment(agent, settings)
  const homePath = env.HOME ?? env.USERPROFILE
  // ACP chats also search their installers' folders after PATH.
  const command = spec?.command ?? agent
  const pathEnv = [
    env.PATH ?? env.Path,
    ...(spec?.installDirectories({ env, homePath: homePath ?? homedir() }) ?? [])
  ]
    .filter(Boolean)
    .join(delimiter)
  const effectivePathEnv = pathEnv || null
  const program = await resolveCliCommandAsync(command, {
    pathEnv: effectivePathEnv,
    ...(homePath ? { homePath } : {})
  })
  if (
    !isAbsolute(program) ||
    WINDOWS_DRIVE_MOUNT.test(program) ||
    (agent === 'codex' &&
      isCodexAppFallback(program, effectivePathEnv) &&
      installedManagedAgentCommand('codex') !== null)
  ) {
    return null
  }
  const realPath = await installedFile(program)
  // Orca's own copies live in its data folder and update without asking.
  if (
    !realPath ||
    isPathInsideOrEqual(join(getProfileUserDataPath(), 'agent-runtimes'), realPath)
  ) {
    return null
  }
  const npmPackage = await npmPackageInstall(realPath)
  return {
    program,
    realPath,
    env,
    command,
    version: { prefixArgs: spec?.versionArgs ?? [], env: { ...env, ...spec?.env } },
    ...(npmPackage ? { npmPackage } : {})
  }
}

// npm lays a global package out as `node_modules/<name>` or `node_modules/@scope/<name>`, with dependencies nested
// deeper; deriving the identity from the segments just inside the outermost boundary survives the platform packages
// CLIs nest (`@openai/codex` shipping `@openai/codex-linux-x64`), which a manifest name alone would trust wrongly.
const NPM_PACKAGE_NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/
const PLATFORM_PACKAGE_VARIANT =
  /-(linux|darwin|win32|android|freebsd|openbsd|netbsd|sunos|aix)-(x64|x86|ia32|arm64|armv6|armv7|arm|riscv64|loong64|ppc64|ppc64le|s390x|mips64|wasm32)(-|$)/

export async function npmPackageInstall(
  realPath: string,
  platform: NodeJS.Platform = process.platform
): Promise<OwnAgentCli['npmPackage'] | undefined> {
  // Windows shims live in the prefix root outside node_modules, and Windows prefixes are the user's.
  if (platform === 'win32') {
    return undefined
  }
  let directory = realPath
  let child: string | null = null
  let boundary: string | undefined
  let segments: readonly string[] | undefined
  while (true) {
    const parent = dirname(directory)
    if (parent === directory) {
      break
    }
    if (basename(parent) === 'node_modules') {
      boundary = parent
      const head = basename(directory)
      segments = head.startsWith('@') && child !== null ? [head, basename(child)] : [head]
    }
    child = directory
    directory = parent
  }
  if (!boundary || !segments) {
    return undefined
  }
  // A hoisted platform variant (`@openai/codex-linux-x64` at top level) names its owner only when the
  // stripped sibling package is actually installed beside it; the path alone cannot say otherwise.
  const variant = PLATFORM_PACKAGE_VARIANT.exec(segments.at(-1) ?? '')
  if (variant) {
    segments = [...segments.slice(0, -1), segments.at(-1)!.slice(0, variant.index)]
  }
  const name = segments.join('/')
  if (!NPM_PACKAGE_NAME.test(name)) {
    return undefined
  }
  const manifest: { name?: unknown } | null = await readFile(
    join(boundary, ...segments, 'package.json'),
    'utf8'
  )
    .then((contents) => JSON.parse(contents))
    .catch(() => null)
  if (manifest?.name !== name) {
    return undefined
  }
  const packageDirectory = join(boundary, ...segments)
  // npm replaces the package by renaming it under its parent, deleting its tree, and relinking the
  // command in the prefix bin; probe each. Only the standard POSIX `<prefix>/lib/node_modules` shape
  // locates that bin, which other managers' layouts do not follow.
  const probed = new Set([join(boundary, segments[0]), packageDirectory, boundary])
  if (basename(dirname(boundary)) === 'lib') {
    probed.add(join(dirname(dirname(boundary)), 'bin'))
  }
  const writable = await Promise.all(
    [...probed].map((directory) =>
      access(directory, constants.W_OK).then(
        () => true,
        () => false
      )
    )
  ).then((writabilities) => writabilities.every(Boolean))
  return { packageName: name, directory: packageDirectory, writable }
}
