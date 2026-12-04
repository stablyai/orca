import { isAgentStatusHooksSwitchedOnForAgent } from '../../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { prepareManagedWslCodexHomeBeforeShellLaunch } from '../../../../codex/hooks/installation/managed-wsl-home-shell-preflight'
import { homedir, hostname } from 'node:os'
import { defineMethod, type RpcContext } from '../../core'
import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
import { whenClientHooksReconciled } from '../../../client/settings/runtime-client-hook-reconcile'
import {
  AgentHookAnswerOpenQuestionParams,
  AgentHookAnswerParams,
  AgentHookDecideParams,
  AgentHookQuestionParams,
  PrepareCodexForWslPaneParams
} from '../../../../../shared/rpc-contract/accounts/agent-hooks-params'
import {
  AGENT_HOOK_CONSENT_ACTIVE,
  isAgentHookTarget
} from '../../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookOpenQuestion,
  AgentHookQuestion
} from '../../../../../shared/agent-hook-listener/configuration/agent-hook-question'
import { isWslHostOrcadProcessAsync } from '../../../../wsl/filesystem/wsl-guest-windows-drive-path'

const NO_HOST_QUESTION = 'There is no hook question to answer on this computer.'

/**
 * The host owns its question: its own CLI and any connected desktop or CLI of its owner may read and
 * answer it. A plugin or a phone never may, and a WSL host's hooks belong to the desktop's relay.
 */
async function isHostQuestionRefused(context: RpcContext): Promise<boolean> {
  return (
    !AGENT_HOOK_CONSENT_ACTIVE ||
    context.plugin !== undefined ||
    context.clientKind === 'mobile' ||
    (await isWslHostOrcadProcessAsync())
  )
}

/** Keeps two hosts' question ids apart; a host with no published identity falls back to its account. */
function questionHostId(context: RpcContext): string {
  return (
    getPublishedHostDescriptor(context.runtime.getRuntimeId())?.installationId ??
    `${hostname()}:${homedir()}`
  )
}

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
    name: 'agentHooks.openQuestion',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    // What a connecting desktop or script reads: the one question this host holds, if any.
    handler: async (_params, context): Promise<AgentHookOpenQuestion> => {
      if (await isHostQuestionRefused(context)) {
        return { open: false }
      }
      const { readAgentHookOpenQuestion } =
        await import('../../../../agent-hooks/installation/agent-hook-consent-service-instance')
      return readAgentHookOpenQuestion(context.runtime.requireStore(), questionHostId(context))
    }
  }),
  defineMethod({
    name: 'agentHooks.answerOpenQuestion',
    permission: 'settings-write',
    share: 'not-shared',
    params: AgentHookAnswerOpenQuestionParams,
    handler: async (params, context) => {
      const { agent, choice, questionId } = params
      if (
        (await isHostQuestionRefused(context)) ||
        (agent !== undefined && !isAgentHookTarget(agent))
      ) {
        throw new Error(NO_HOST_QUESTION)
      }
      const { answerAgentHookOpenQuestion } =
        await import('../../../../agent-hooks/installation/agent-hook-consent-service-instance')
      const result = await answerAgentHookOpenQuestion(
        context.runtime.requireStore(),
        choice,
        agent,
        questionId === undefined ? undefined : { hostId: questionHostId(context), questionId }
      )
      // A host that already used Orca answers exactly like one that cannot be asked.
      if (!result) {
        throw new Error(NO_HOST_QUESTION)
      }
      return result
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
