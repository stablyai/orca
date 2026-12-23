import { join } from 'node:path'
import {
  isLegacyAgentSessionAccountHome,
  requireLegacyAgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { NativeReview } from '../../../../shared/rpc-contract/agent-blind-review-params'
import type { StructuredAgentModelCatalogDeps } from '../installation/structured-agent-runtime-registration-types'
import { createStructuredAgentEnvironmentResolvers } from '../environment/structured-agent-shell-environment'
import { kimiConnection, piConnection } from './account-models'
import { scopedModelConnection } from './model-connection'
import type { ReviewConnection } from './model-review'
import { openCodeConnection } from './opencode-models'
import { accountProfileConnection, terminalProfileConnection } from './profile-models'

export async function resolveReviewConnection(
  agent: NativeReview['agent'],
  model: string,
  deps: StructuredAgentModelCatalogDeps
): Promise<ReviewConnection> {
  const profile = deps.resolveAgentLaunchEnv?.(agent) ?? {}
  const scoped = scopedModelConnection(agent, profile, model)
  if (scoped) {
    return scoped
  }

  if (agent === 'continue' || agent === 'openclaw' || agent === 'mistral-vibe') {
    return terminalProfileConnection(agent, profile, model)
  }

  // Only these adapters may inspect a pinned account directory.
  if (
    !deps.resolveAgentAccountHome ||
    ![
      'opencode',
      'opencode2',
      'kilo',
      'mimo-code',
      'pi',
      'omp',
      'kimi',
      'qwen-code',
      'gemini',
      'dsh',
      'hermes'
    ].includes(agent)
  ) {
    throw new Error('No agent-scoped model connection.')
  }
  const account = await deps.resolveAgentAccountHome(agent)
  if (agent === 'pi' || agent === 'omp') {
    return piConnection(requireLegacyAgentSessionAccountHome(account).path, model)
  }
  if (agent === 'qwen-code' || agent === 'gemini' || agent === 'dsh' || agent === 'hermes') {
    const root = requireLegacyAgentSessionAccountHome(account).path
    return accountProfileConnection(agent, agent === 'gemini' ? join(root, '.gemini') : root, model)
  }
  const env = await createStructuredAgentEnvironmentResolvers({
    ...deps,
    prewarm: false
  }).resolveAgentEnvironment(agent)
  if (agent === 'opencode' || agent === 'opencode2') {
    if (isLegacyAgentSessionAccountHome(account)) {
      throw new Error('Missing OpenCode account.')
    }
    const { environmentForStructuredOpenCodeAccountHome } =
      await import('../../../opencode/accounts/opencode-structured-account-home')
    const { getManagedDataAccountService } = await import('../../../managed-data-accounts/service')
    const pinned = environmentForStructuredOpenCodeAccountHome(account, {
      managedAccounts: getManagedDataAccountService(),
      baseEnvironment: env
    })
    return openCodeConnection(agent, pinned, model)
  }
  const home = requireLegacyAgentSessionAccountHome(account).path
  if (agent === 'kilo' || agent === 'mimo-code') {
    return openCodeConnection(agent, { ...env, XDG_DATA_HOME: home }, model)
  }
  if (agent === 'kimi') {
    return kimiConnection(home, model, env)
  }
  throw new Error('No isolated model connection.')
}
