import { lstat, readFile, readlink, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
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
import type { AgentCliUpdateSettings, OwnAgentCli } from './agent-cli-own-install'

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
  if (
    unwritableDirectory ||
    program !== join(home, '.local/bin/claude') ||
    realPath !== join(home, '.local/share/claude/versions', installedVersion) ||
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
      resolve(dirname(program), await readlink(program)) !== realPath ||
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
