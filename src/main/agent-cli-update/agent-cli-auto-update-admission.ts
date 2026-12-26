import type { Stats } from 'node:fs'
import type { ParseError } from 'jsonc-parser'
import { lstat, readFile, readlink, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import { isTuiAgentEnabled } from '../../shared/agent-launch/catalog/tui-agent-selection'
import { hasExplicitTuiLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import { supportsAgentCliAutoUpdate } from '../runtime/host-runtime-capabilities'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import {
  hasNativeExecutableMagic,
  NATIVE_EXECUTABLE_HEAD_BYTES,
  readFileHead
} from '../../shared/shell/launch/cli-runtime-pairing-inputs'
import { resolveAgentCliUpdateMode } from '../../shared/updater/agent-cli-update-mode'
import { withoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { resolveClaudeGlobalConfigFileAsync } from '../claude/configuration/claude-folder-trust-file-async'
import { claudeManagedSettingsFile } from '../claude/configuration/claude-managed-settings-file'
import type { AgentCliLookupResult } from './agent-cli-cached-lookup'
import {
  claudeMacBundleVersion,
  findOwnAgentCli,
  type AgentCliUpdateSettings,
  type OwnAgentCli
} from './agent-cli-own-install'

type Candidate = {
  remote?: boolean
  explicitAuto?: boolean
  agent: string
  installedVersion: string
  release: AgentCliLookupResult<string>
  cli: Pick<OwnAgentCli, 'program' | 'realPath' | 'env' | 'unwritableDirectory'>
  /** Host environment before Orca adds startup prompt suppression. */
  userEnv: NodeJS.ProcessEnv
  settings: AgentCliUpdateSettings
}

export function disablesUpdates(env: NodeJS.ProcessEnv, includesStartupDefaults = false): boolean {
  return [
    includesStartupDefaults && env.DISABLE_AUTOUPDATER === '1'
      ? undefined
      : env.DISABLE_AUTOUPDATER,
    env.DISABLE_UPDATES,
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC
  ].some((value) => value && !/^(0|false)$/i.test(value))
}

const policySchema = lazyZodSchema(() =>
  z.object({
    env: z.record(z.string(), z.string()).optional(),
    minimumVersion: z.string().optional(),
    autoUpdates: z.boolean().optional()
  })
)

async function permitsUpdates(file: string, explicitAuto: boolean): Promise<boolean> {
  try {
    const policy = policySchema.parse(
      JSON.parse(withoutByteOrderMark(await readFile(file, 'utf8')))
    )
    return (
      !policy.minimumVersion &&
      (explicitAuto || policy.autoUpdates !== false) &&
      !disablesUpdates(policy.env ?? {})
    )
  } catch (error) {
    return isDefinitiveAbsence(error)
  }
}

async function absent(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return false
  } catch (error) {
    return isDefinitiveAbsence(error)
  }
}

async function ownedLink(link: string, target: string): Promise<boolean> {
  const file = await lstat(link)
  if (!file.isSymbolicLink() || file.uid !== process.getuid?.()) {
    return false
  }
  // Normalizing a raw link could hide a detour through another symlink.
  const value = await readlink(link)
  return value === target || value === relative(dirname(link), target)
}

async function protectedBundle(
  home: string,
  program: string,
  versionLink: string,
  realPath: string
): Promise<boolean> {
  const root = resolve(home)
  const parents = [root, dirname(program)]
  for (let dir = dirname(realPath); dir !== root; dir = dirname(dir)) {
    if (dir === dirname(dir)) {
      return false
    }
    parents.push(dir)
  }
  for (const parent of parents) {
    const dir = await lstat(parent)
    if (!dir.isDirectory() || dir.uid !== process.getuid?.() || dir.mode & 0o022) {
      return false
    }
  }
  return (await ownedLink(program, versionLink)) && (await ownedLink(versionLink, realPath))
}

export async function isAgentCliAutoUpdateEligible({
  remote,
  explicitAuto = false,
  agent,
  installedVersion,
  release,
  cli,
  settings,
  userEnv
}: Candidate): Promise<boolean> {
  if (
    agent !== 'claude' ||
    !supportsAgentCliAutoUpdate() ||
    (!remote && resolveAgentCliUpdateMode(settings) === 'off') ||
    !isTuiAgentEnabled(agent, settings.disabledTuiAgents) ||
    hasExplicitTuiLaunchCommand(settings, agent) ||
    !release.fresh ||
    !release.value ||
    !/^\d+\.\d+\.\d+$/.test(release.value) ||
    compareAppVersions(release.value, installedVersion) <= 0 ||
    !/^\d+\.\d+\.\d+$/.test(installedVersion)
  ) {
    return false
  }

  const home = homedir()
  const { program, realPath, env, unwritableDirectory } = cli
  const versionLink = join(home, '.local/share/claude/versions', installedVersion)
  const bundle = realPath !== versionLink
  if (
    unwritableDirectory ||
    program !== join(home, '.local/bin/claude') ||
    (bundle &&
      (remote || !explicitAuto || claudeMacBundleVersion(realPath) !== installedVersion)) ||
    env.HOME !== home ||
    env.CLAUDE_CONFIG_DIR ||
    disablesUpdates(userEnv) ||
    disablesUpdates(settings.agentDefaultEnv?.claude ?? {}) ||
    disablesUpdates(env, true)
  ) {
    return false
  }
  try {
    if (
      (await realpath(dirname(program))) !== dirname(program) ||
      (bundle
        ? !(await protectedBundle(home, program, versionLink, realPath))
        : resolve(dirname(program), await readlink(program)) !== realPath) ||
      (await realpath(program)) !== realPath
    ) {
      return false
    }
    const file = await lstat(realPath)
    if (
      !file.isFile() ||
      file.uid !== process.getuid?.() ||
      !(file.mode & 0o100) ||
      file.mode & 0o6022
    ) {
      return false
    }
    const head = await readFileHead(realPath, NATIVE_EXECUTABLE_HEAD_BYTES)
    if (
      !hasNativeExecutableMagic(head) ||
      (process.platform === 'linux' ? head[0] !== 0x7f : ![0xcf, 0xca].includes(head[0]))
    ) {
      return false
    }
    const managed = claudeManagedSettingsFile()
    return (
      managed === claudeManagedSettingsFile(env) &&
      (await absent(managed)) &&
      (await absent(join(dirname(managed), 'managed-settings.d'))) &&
      (await permitsUpdates(join(home, '.claude/settings.json'), explicitAuto)) &&
      (await permitsUpdates(join(home, '.claude/settings.local.json'), explicitAuto)) &&
      (await permitsUpdates(
        await resolveClaudeGlobalConfigFileAsync({ env, homeDir: home, style: 'posix' }),
        explicitAuto
      ))
    )
  } catch {
    return false
  }
}

const copilotSettings = lazyZodSchema(() =>
  z.object({
    autoUpdate: z.literal(true).optional(),
    autoUpdatesChannel: z.literal('stable').optional()
  })
)

export async function allowsDirectUpdate(
  agent: 'omp' | 'copilot',
  env: Record<string, string>,
  read: (path: string) => Promise<string>
) {
  if (agent === 'copilot') {
    if (env.COPILOT_HOME || /^(0|false)$/i.test(env.COPILOT_AUTO_UPDATE ?? '')) {
      return false
    }
    const { parse } = await import('jsonc-parser')
    try {
      const json = await read(join(homedir(), '.copilot/settings.json'))
      const errors: ParseError[] = []
      const settings = parse(withoutByteOrderMark(json), errors)
      return errors.length === 0 && copilotSettings.safeParse(settings).success
    } catch (error) {
      return error instanceof Error && 'code' in error && error.code === 'ENOENT'
    }
  }
  const { ompAgentDir, ompDefaultAgentDir, readOmpSettings } =
    await import('../omp/omp-mcp-servers')
  const dir = ompAgentDir(env) ?? ompDefaultAgentDir(homedir(), env)
  if (!isAbsolute(dir)) {
    return false
  }
  const config = await readOmpSettings(dir, read)
  if (!config) {
    return false
  }
  const update = config.update
  return (
    (config['update.channel'] === undefined || config['update.channel'] === 'stable') &&
    config['update.auto'] !== false &&
    (update === undefined ||
      (update !== null &&
        typeof update === 'object' &&
        (!('channel' in update) || update.channel === 'stable') &&
        (!('auto' in update) || update.auto !== false)))
  )
}

/** Never follow a package shim or an alternate installation, including after a failed replacement. */
export async function directAutoInstall(
  agent: 'omp' | 'copilot',
  settings: AgentCliUpdateSettings,
  valid: () => boolean
): Promise<{ cli: OwnAgentCli; stamp: string } | null> {
  if (
    !supportsAgentCliAutoUpdate() ||
    !isTuiAgentEnabled(agent, settings.disabledTuiAgents) ||
    hasExplicitTuiLaunchCommand(settings, agent)
  ) {
    return null
  }
  const home = homedir()
  const program = join(home, '.local/bin', agent)
  try {
    const file = await lstat(program)
    const uid = process.getuid?.()
    if (
      !file.isFile() ||
      file.uid !== uid ||
      file.nlink !== 1 ||
      !(file.mode & 0o100) ||
      file.mode & 0o6022 ||
      !valid()
    ) {
      return null
    }
    for (const folder of [home, join(home, '.local'), dirname(program)]) {
      const dir = await lstat(folder)
      if (!dir.isDirectory() || dir.uid !== uid || dir.mode & 0o022 || !(dir.mode & 0o200)) {
        return null
      }
    }
    const cli = await findOwnAgentCli(agent, settings, program)
    if (
      !cli ||
      cli.env.HOME !== home ||
      disablesUpdates(cli.env) ||
      (agent === 'omp' && !cli.env.PATH)
    ) {
      return null
    }
    const head = await readFileHead(program, NATIVE_EXECUTABLE_HEAD_BYTES)
    if (
      !hasNativeExecutableMagic(head) ||
      (process.platform === 'linux' ? head[0] !== 0x7f : ![0xcf, 0xca].includes(head[0]))
    ) {
      return null
    }
    // OMP selects the update target by searching PATH again.
    if (agent === 'omp') {
      cli.env = { ...cli.env, PATH: [dirname(program), cli.env.PATH].join(delimiter) }
    }
    return { cli, stamp: fileStamp(file) }
  } catch {
    return null
  }
}

const fileStamp = (file: Stats) => [file.dev, file.ino, file.ctimeMs, file.size].join(':')
export async function sameDirectFile({ cli, stamp }: { cli: OwnAgentCli; stamp: string }) {
  return lstat(cli.program).then(
    (file) => fileStamp(file) === stamp,
    () => false
  )
}
