import { randomUUID } from 'node:crypto'
import {
  normalizeCustomAcpAgents,
  resolveCustomAcpAgentSelector
} from '#shared/acp/custom-acp-agents'
import { customAcpFocusWarning } from '#shared/agent-launch/custom-agent-focus-warning'
import {
  normalizeCustomCliAgents,
  resolveCustomCliAgentSelector
} from '#shared/agent-launch/custom-cli-agents'
import { createOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionSendBody } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/structured-agent-session-projection'
import { AgentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { CustomAcpAgentLaunch } from '#shared/rpc-contract/agent-launch/custom-acp-agent-launch-params'
import type { CustomAcpAgentLaunchParams } from '#shared/rpc-contract/agent-launch/custom-acp-agent-launch-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callerTabPerson } from '../../../../bots/team-share/teammate-rules'
import { chatAuthorOf } from '../../../../bots/team-share/bot-share-chats'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { supportedStructuredSeedOptions } from '../../../agent-session/installation/structured-agent-runtime-metadata'
import { assertAgentPromptRequestActive } from '../../../terminal/input/agent-prompt-signals'
import { InvalidArgumentError, notShared, type RpcContext } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { structuredCallerFor } from '../structured-sessions/creation/structured-agent-session-gate'
import {
  commitStructuredAgentSessionCreate,
  prepareStructuredAgentSessionCreateForWorktree,
  structuredAgentSessionCreateIntentFingerprint
} from '../structured-sessions/creation/structured-agent-session-create'
import { resolveUncommittedStructuredCreate } from '../structured-sessions/creation/structured-agent-session-precommit-refusal'
import {
  agentLaunchCallerNavigationId,
  selectCreatedLaunchTabForCaller
} from './agent-launch-caller-selection'
import {
  agentLaunchMovesHostWindow,
  agentLaunchTabViewerRule
} from './agent-launch-tab-publication'
import { forwardCustomAgentLaunchIfRemote } from './remote-custom-agent-launch'

function buildLaunchOptions(
  agent: string,
  params: Pick<CustomAcpAgentLaunchParams, 'model' | 'effort'>
): Record<string, string> | undefined {
  const raw: Record<string, string> = {}
  if (params.model) {
    raw.model = params.model
  }
  if (params.effort) {
    raw.effort = params.effort
  }
  if (Object.keys(raw).length === 0) {
    return undefined
  }
  const supported = supportedStructuredSeedOptions(agent, raw)
  return Object.keys(supported).length > 0 ? supported : undefined
}

async function launchCustomAcpAgentOnHost(
  params: CustomAcpAgentLaunchParams,
  context: RpcContext
): Promise<RpcResultByMethod['customAcpAgent.launch']> {
  const forwarded = await forwardCustomAgentLaunchIfRemote(context, 'customAcpAgent.launch', params)
  if (forwarded) {
    return forwarded
  }
  const settings = context.runtime.parts.host.requireStore().getSettings()
  const resolved = resolveCustomAcpAgentSelector(
    normalizeCustomAcpAgents(settings.customAcpAgents),
    params.agent
  )
  if (!resolved.ok) {
    if (!resolved.ambiguous) {
      const cliMatch = resolveCustomCliAgentSelector(
        normalizeCustomCliAgents(settings.customCliAgents),
        params.agent
      )
      if (cliMatch.ok) {
        throw new InvalidArgumentError(
          `Custom CLI agent "${cliMatch.entry.name}" (${cliMatch.entry.id}) launches in a terminal. Omit --surface or pass --surface terminal.`
        )
      }
    }
    throw new InvalidArgumentError(resolved.error)
  }
  const entry = resolved.entry
  const sessionId = createOrcaSessionId(randomUUID)
  const trimmedPrompt = params.prompt?.trim() ?? ''
  const firstMessage =
    trimmedPrompt.length > 0
      ? {
          clientMessageId: createStructuredAgentSessionOperationId(randomUUID),
          body: structuredAgentSessionSendBody(params.prompt!, [])
        }
      : undefined
  const options = buildLaunchOptions(entry.id, params)
  const presentation =
    params.presentation === 'focused' && !agentLaunchMovesHostWindow(context)
      ? 'background'
      : params.presentation
  const activate = presentation === 'focused'
  const baseEnvelope = {
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence: null,
    payloadFingerprint: ''
  }
  const createArgs = {
    runtime: context.runtime,
    seedSource: options?.model ? ('configured' as const) : ('chat' as const),
    ensureHost: async () => {
      await context.runtime.parts.chatHost.ensureStructuredAgentSessionHost()
      const host = getStructuredAgentSessionHost()
      if (!host) {
        throw new Error('Structured agent session host unavailable')
      }
      return host
    },
    caller: structuredCallerFor(context),
    envelope: firstMessage
      ? {
          ...baseEnvelope,
          payloadFingerprint: structuredAgentSessionCreateIntentFingerprint({
            envelope: baseEnvelope,
            worktree: params.worktree,
            agent: entry.id,
            ...(options ? { options } : {}),
            ...(options?.model ? { optionsMode: 'replace-model-selection' as const } : {}),
            firstMessage
          })
        }
      : baseEnvelope,
    worktree: params.worktree,
    agent: entry.id,
    ...(options ? { options } : {}),
    ...(options?.model ? { optionsMode: 'replace-model-selection' as const } : {}),
    ...(firstMessage ? { firstMessage, atRest: true as const } : {}),
    ...(context.signal ? { beforeDelivery: () => !context.signal!.aborted } : {})
  }
  const prepared = await resolveUncommittedStructuredCreate(
    () => prepareStructuredAgentSessionCreateForWorktree(createArgs),
    entry.id
  )
  if ('refusal' in prepared) {
    throw new AgentSessionRefusalError(prepared.refusal)
  }
  assertAgentPromptRequestActive(context.signal)
  const created = await commitStructuredAgentSessionCreate({
    runtime: context.runtime,
    caller: createArgs.caller,
    prepared,
    activate,
    person: callerTabPerson(context.callerScope),
    stampsActsFor: true,
    author: chatAuthorOf(context.callerScope)
  })
  if (!created.ok) {
    throw new AgentSessionRefusalError(created.refusal)
  }
  const worktreeId = prepared.tab?.workspaceId ?? prepared.attachParams.location.workspaceId
  let warning: string | undefined
  if (params.presentation === 'focused') {
    const callerNavigationId = agentLaunchCallerNavigationId(context)
    if (callerNavigationId !== null) {
      const selected = await selectCreatedLaunchTabForCaller(
        context.runtime.parts.tabEdits,
        worktreeId,
        { sessionId: created.value.sessionId },
        callerNavigationId,
        { follow: true }
      )
      if (!selected) {
        warning = customAcpFocusWarning(created.value.sessionId)
      }
    } else if (agentLaunchTabViewerRule(context, params.presentation) === 'focus-window') {
      if (
        context.runtime.parts.window?.windowNotifierFor &&
        !context.runtime.parts.window.windowNotifierFor(worktreeId)
      ) {
        warning = customAcpFocusWarning(created.value.sessionId)
      } else {
        context.runtime.parts.chats.focusLaunchedChatInHostWindow(
          worktreeId,
          created.value.sessionId
        )
      }
    } else if (!agentLaunchMovesHostWindow(context)) {
      warning = customAcpFocusWarning(created.value.sessionId)
    }
  }
  const handle = structuredAgentSessionTabId(created.value.sessionId)
  return {
    sessionId: created.value.sessionId,
    handle,
    tabId: created.value.tabId ?? handle,
    worktreeId,
    customAgentId: entry.id,
    customAgentName: entry.name,
    ...(firstMessage ? { promptDelivered: Boolean(created.value.firstMessage) } : {}),
    ...(warning ? { warning } : {})
  }
}

export const CUSTOM_ACP_AGENT_METHODS = [
  defineLayoutWriteMethod({
    name: 'customAcpAgent.launch',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: CustomAcpAgentLaunch,
    handler: (params, context): Promise<RpcResultByMethod['customAcpAgent.launch']> =>
      launchCustomAcpAgentOnHost(params, context)
  })
]
