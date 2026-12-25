import {
  applyClaudeEnvPatch,
  CLAUDE_AUTH_ENV_VARS
} from '../../../claude-accounts/runtime-auth/environment'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { TerminalCreateOptions } from './terminal-create-options'

export function terminalAgentAccountRouting(
  planEnv: Record<string, string> | undefined,
  options: Pick<TerminalCreateOptions, 'accountEnv' | 'envToDelete' | 'launchSource'>,
  agent: string
): Pick<TerminalCreateOptions, 'env' | 'envToDelete'> {
  const env = options.accountEnv ? { ...planEnv, ...options.accountEnv } : planEnv
  if (
    !env ||
    agent !== 'claude' ||
    options.launchSource !== 'orchestration' ||
    !options.accountEnv?.CLAUDE_CONFIG_DIR
  ) {
    return env ? { env } : {}
  }
  applyClaudeEnvPatch(env, {}, { stripAuthEnv: true })
  delete env[CLAUDE_PROFILE_POINTER_ENV]
  return {
    env,
    envToDelete: [
      ...(options.envToDelete ?? []),
      ...CLAUDE_AUTH_ENV_VARS,
      CLAUDE_PROFILE_POINTER_ENV,
      ...(!env.ANTHROPIC_CUSTOM_HEADERS ? ['ANTHROPIC_CUSTOM_HEADERS'] : [])
    ]
  }
}
