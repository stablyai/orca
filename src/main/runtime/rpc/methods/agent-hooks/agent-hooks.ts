import { isAgentStatusHooksSwitchedOnForAgent } from '../../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { prepareManagedWslCodexHomeBeforeShellLaunch } from '../../../../codex/hooks/installation/managed-wsl-home-shell-preflight'
import { defineMethod } from '../../core'
import { whenClientHooksReconciled } from '../../../client/settings/runtime-client-hook-reconcile'
import {
  AgentHookAnswerParams,
  AgentHookDecideParams,
  AgentHookQuestionParams,
  PrepareCodexForWslPaneParams
} from '../../../../../shared/rpc-contract/accounts/agent-hooks-params'
import {
  AGENT_HOOK_CONSENT_ACTIVE,
  isAgentHookTarget
} from '../../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookQuestion } from '../../../../../shared/agent-hook-listener/configuration/agent-hook-question'
import { isWslHostOrcadProcessAsync } from '../../../../wsl/filesystem/wsl-guest-windows-drive-path'

export const AGENT_HOOK_METHODS = [
  defineMethod({
    name: 'agentHooks.statuses',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    // Paired clients' Settings › Agents rows show what this host has on disk.
    handler: async () => {
      if (!AGENT_HOOK_CONSENT_ACTIVE) {
        throw new Error('Agent hook consent is unavailable on this host.')
      }
      // The desktop's WSL relay owns these hooks; its own Settings rows answer for them.
      if (await isWslHostOrcadProcessAsync()) {
        return { statuses: [], sharedWithDesktop: true }
      }
      // A client's agent toggle starts a hook update; report disk after it, not mid-way.
      await whenClientHooksReconciled()
      const { readManagedAgentHookStatusesOffMain } =
        await import('../../../../agent-hooks/installation/managed-agent-hook-status-reads')
      return {
        statuses: await readManagedAgentHookStatusesOffMain(),
        sharedWithDesktop: false
      }
    }
  }),
  defineMethod({
    name: 'agentHooks.decide',
    permission: 'settings-write',
    share: 'not-shared',
    params: AgentHookDecideParams,
    // A paired client's Install/Remove: the same install, failure rollback and removal as the card.
    handler: async (params, { runtime }) => {
      if (
        !AGENT_HOOK_CONSENT_ACTIVE ||
        !isAgentHookTarget(params.agent) ||
        (await isWslHostOrcadProcessAsync())
      ) {
        throw new Error('Agent hooks for this agent are not managed here.')
      }
      const { decidePairedClientAgentHooks } =
        await import('../../../../agent-hooks/installation/agent-hook-consent-service-instance')
      return {
        statuses: await decidePairedClientAgentHooks(
          runtime.requireStore(),
          params.agent,
          params.decision
        )
      }
    }
  }),
  defineMethod({
    name: 'agentHooks.question',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentHookQuestionParams,
    // The local CLI shows this in a terminal, or hands it to the agent driving it.
    handler: async (params, { runtime, clientKind }): Promise<AgentHookQuestion> => {
      // A WSL host's hooks belong to the desktop's relay, as for decide.
      if (
        !AGENT_HOOK_CONSENT_ACTIVE ||
        clientKind !== undefined ||
        (await isWslHostOrcadProcessAsync())
      ) {
        return { ask: false }
      }
      const { readAgentHookQuestion } =
        await import('../../../../agent-hooks/installation/agent-hook-consent-service-instance')
      return readAgentHookQuestion(runtime.requireStore(), params.agent)
    }
  }),
  defineMethod({
    name: 'agentHooks.answer',
    permission: 'settings-write',
    share: 'not-shared',
    params: AgentHookAnswerParams,
    handler: async (params, { runtime, clientKind }) => {
      if (
        !AGENT_HOOK_CONSENT_ACTIVE ||
        clientKind !== undefined ||
        !isAgentHookTarget(params.agent) ||
        (await isWslHostOrcadProcessAsync())
      ) {
        throw new Error('There is no hook question to answer on this computer.')
      }
      const { answerAgentHookQuestion } =
        await import('../../../../agent-hooks/installation/agent-hook-consent-service-instance')
      return {
        statuses: await answerAgentHookQuestion(runtime.requireStore(), params.agent, params.choice)
      }
    }
  }),
  defineMethod({
    name: 'agentHooks.prepareCodexForWslPane',
    permission: 'workspace',
    share: 'not-shared',
    params: PrepareCodexForWslPaneParams,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind !== undefined) {
        throw new Error('Codex hook preparation is only available to the local Orca CLI.')
      }
      return await prepareManagedWslCodexHomeBeforeShellLaunch({
        env: {
          CODEX_HOME: params.codexHome,
          ORCA_CODEX_HOME: params.orcaCodexHome,
          WSL_DISTRO_NAME: params.wslDistro
        },
        // The guest's own default: this computer's new-profile record never applies inside WSL.
        hooksEnabled: isAgentStatusHooksSwitchedOnForAgent(
          runtime.requireStore().getSettings(),
          'codex'
        )
      })
    }
  })
]
