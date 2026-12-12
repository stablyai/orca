import { accountProvider } from '../../../shared/agent-accounts/access/agent-access-policy'
import { recognizeAgentLaunchCommand } from '../../../shared/agent-launch/startup/agent-command-line-intent'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { buildInheritedLocalPtyEnvironment } from '../../providers/local-pty/local-pty-spawn-environment'
import { stripInheritedOrcaCodexHomeOverride } from '../../ipc/pty/host-env/codex-home'
import { clearProviderPtyState } from '../../ipc/pty/provider/state-cleanup'
import { checkProjectAgentAccess } from './project-agent-access'
import { agentAccessCommandContext } from './agent-access-command-args'
import { ProjectAgentAccessError } from './project-agent-access-error'
import { deleteEnvKeys } from '../../../shared/runtime/install-sibling-require'
import {
  CLAUDE_ACCESS_ENV_KEYS,
  CODEX_ACCESS_ENV_KEYS,
  normalizeAgentAccessEnvironment
} from './project-agent-access-environment'
import type { PtySpawnOptions } from '../../providers/pty/provider-contract'
import type { AgentStartupShell } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'

type PreparedAccessInput = Parameters<typeof assertPreparedPtyAgentAccess>[0]

/** Used after project defaults and all launch-option transformations. */
export function preparedPtyAgentAccess(input: Omit<PreparedAccessInput, 'env' | 'envToDelete'>) {
  return async (spawn: PtySpawnOptions, shell: AgentStartupShell): Promise<void> => {
    const checked = await assertPreparedPtyAgentAccess({
      ...input,
      command: spawn.command ?? input.command,
      env: spawn.env,
      envToDelete: spawn.envToDelete,
      shell
    })
    if (checked) {
      spawn.env = checked.env
      spawn.envToDelete = checked.envToDelete
    }
  }
}

export async function assertPreparedPtyAgentAccess(
  input: Parameters<typeof checkProjectAgentAccess>[0] & {
    envToDelete?: string[]
    selectedCodexHomePath: string | null
    skipCodexHomeEnv: boolean
    stripInheritedOrcaCodexHome: boolean
    cleanupSessionId?: string
  }
): Promise<{ env: Record<string, string>; envToDelete: string[] } | undefined> {
  try {
    if (
      (!input.agent && !input.command) ||
      input.store?.getSettings().agentAccessPolicy === undefined
    ) {
      return undefined
    }
    const explicit = input.env
      ? Object.fromEntries(
          Object.entries(input.env).filter(
            (entry): entry is [string, string] => entry[1] !== undefined
          )
        )
      : undefined
    const env = buildInheritedLocalPtyEnvironment(explicit, input.envToDelete)
    for (const key of input.envToDelete ?? []) {
      if (key !== 'TERM' || !explicit?.TERM) {
        delete explicit?.[key]
      }
    }
    if (input.skipCodexHomeEnv) {
      delete env.CODEX_HOME
      delete env.ORCA_CODEX_HOME
    } else if (input.selectedCodexHomePath) {
      env.CODEX_HOME = input.selectedCodexHomePath
      env.ORCA_CODEX_HOME = input.selectedCodexHomePath
    } else if (input.stripInheritedOrcaCodexHome) {
      stripInheritedOrcaCodexHomeOverride(env)
    }
    const enforced = await checkProjectAgentAccess({ ...input, env })
    if (!enforced) {
      return { env: explicit ?? {}, envToDelete: input.envToDelete ?? [] }
    }
    const checkedEnv = normalizeAgentAccessEnvironment(env)
    const normalizedExplicit = normalizeAgentAccessEnvironment(explicit ?? {})
    if (!checkedEnv || !normalizedExplicit) {
      throw new ProjectAgentAccessError(
        'Agent access: the launch environment could not be verified.'
      )
    }
    const context = agentAccessCommandContext(input.command, checkedEnv, input.cwd, input.shell)
    const agent =
      recognizeAgentLaunchCommand(context?.command ?? input.command, {
        includeHeadlessOneShot: true
      })?.agent ?? input.agent
    const provider = accountProvider(agent ?? '')
    const claude = provider === 'claude'
    const homeDeletions = new Set(
      (input.envToDelete ?? []).map((key) =>
        process.platform === 'win32' ? key.toUpperCase() : key
      )
    )
    if (
      provider === 'codex' &&
      ((input.selectedCodexHomePath &&
        (homeDeletions.has('CODEX_HOME') || homeDeletions.has('ORCA_CODEX_HOME'))) ||
        (!homeDeletions.has('ORCA_CODEX_HOME') &&
          checkedEnv.ORCA_CODEX_HOME &&
          (homeDeletions.has('CODEX_HOME') ||
            checkedEnv.CODEX_HOME !== checkedEnv.ORCA_CODEX_HOME)) ||
        (homeDeletions.has('CODEX_HOME') && checkedEnv.CODEX_HOME !== undefined))
    ) {
      throw new ProjectAgentAccessError(
        'Agent access: conflicting Codex home selectors could not be verified.'
      )
    }
    const authKeys = claude ? CLAUDE_ACCESS_ENV_KEYS : CODEX_ACCESS_ENV_KEYS
    const identityKeys = claude
      ? ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR']
      : ['HOME', 'USERPROFILE', 'CODEX_HOME', 'ORCA_CODEX_HOME']
    const projected: Record<string, string> = { ...explicit }
    if (process.platform === 'win32') {
      for (const name of [...identityKeys, ...authKeys, CLAUDE_PROFILE_POINTER_ENV]) {
        deleteEnvKeys(projected, [name])
        const value = normalizedExplicit[name]
        if (value !== undefined) {
          projected[name] = value
        }
      }
    }
    for (const key of identityKeys) {
      if (checkedEnv[key] === undefined) {
        delete projected[key]
      } else {
        projected[key] = checkedEnv[key]
      }
    }
    if (
      provider === 'codex' &&
      homeDeletions.has('ORCA_CODEX_HOME') &&
      projected.CODEX_HOME !== undefined
    ) {
      // Older daemons delete after merging, so mask their marker before cleanup can remove CODEX_HOME.
      projected.ORCA_CODEX_HOME = ''
    }
    const defaultResume = claude && context?.env[CLAUDE_PROFILE_POINTER_ENV] === '/dev/null'
    // Keep the default-home wrapper installed without forwarding a mutable profile pointer.
    if (claude) {
      if (defaultResume) {
        projected[CLAUDE_PROFILE_POINTER_ENV] = '/dev/null'
      } else {
        delete projected[CLAUDE_PROFILE_POINTER_ENV]
      }
    }
    return {
      env: projected,
      envToDelete: [
        ...new Set([
          // Canonical Windows home pins must survive inherited-alias deletion requests.
          ...(input.envToDelete ?? []).filter(
            (key) =>
              process.platform !== 'win32' ||
              key.toUpperCase() === 'ORCA_CODEX_HOME' ||
              !identityKeys.includes(key.toUpperCase()) ||
              projected[key.toUpperCase()] === undefined
          ),
          ...authKeys.filter((key) => projected[key] === undefined),
          ...identityKeys.filter((key) => projected[key] === undefined),
          ...(claude && !defaultResume ? [CLAUDE_PROFILE_POINTER_ENV] : [])
        ])
      ]
    }
  } catch (error) {
    if (input.cleanupSessionId) {
      clearProviderPtyState(input.cleanupSessionId)
    }
    throw error
  }
}
