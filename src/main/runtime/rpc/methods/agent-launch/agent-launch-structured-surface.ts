import { randomUUID } from 'node:crypto'
import {
  narrowStructuredLaunchSeedOptions,
  structuredLaunchModelSeedOptions
} from '../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { createStructuredAgentSessionOperationId } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { createOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { AgentLaunchSessionAlreadyExistsError } from '../../../../../shared/agent-launch/contracts/agent-launch-session-already-exists'
import {
  AgentLaunchStructuredSessionRefusedError,
  type AgentLaunchSurfaceFactory
} from '../../../../agent-launch/agent-launch-surface-factories'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { structuredCallerFor } from '../structured-sessions/creation/structured-agent-session-gate'
import { createStructuredAgentSessionForWorktree } from '../structured-sessions/creation/structured-agent-session-create'
import { createBackgroundStructuredAgentSession } from '../structured-agent-session-create-background'
import { supportedStructuredSeedOptions } from '../../../agent-session/installation/structured-agent-runtime-metadata'
import type { HostLaunchContext } from './agent-launch-host-context'

export function agentLaunchStructuredSurface(
  context: HostLaunchContext,
  activate: boolean,
  attachOperationId?: string,
  operationCallerKey?: string
): AgentLaunchSurfaceFactory['createStructuredSession'] {
  const create = async (
    args: Parameters<AgentLaunchSurfaceFactory['createStructuredSession']>[0],
    assertActive?: () => void
  ) => {
    assertActive?.()
    const { worktreeId, agent, options, chatOptions, tabId, withoutPrompt, firstMessage, signal } =
      args
    const requested = args.sessionId
    const sessionId = requested ?? createOrcaSessionId(randomUUID)
    const supported = supportedStructuredSeedOptions(
      agent,
      narrowStructuredLaunchSeedOptions(options)
    )
    const seeded =
      chatOptions ??
      (supported.model
        ? supportedStructuredSeedOptions(
            agent,
            structuredLaunchModelSeedOptions(context.runtime.requireStore().getSettings(), agent, {
              ...supported,
              model: supported.model
            })
          )
        : Object.keys(supported).length > 0
          ? supported
          : undefined)
    const withoutTab = assertActive !== undefined && firstMessage === undefined
    const atRest =
      withoutTab ||
      firstMessage !== undefined ||
      (withoutPrompt === true &&
        context.clientCapabilities?.includes(AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY) ===
          true)
    const createSession = withoutTab
      ? createBackgroundStructuredAgentSession
      : createStructuredAgentSessionForWorktree
    let installed: StructuredAgentSessionHost | undefined
    const created = await createSession({
      runtime: context.runtime,
      ensureHost: async () => {
        // An already committed hidden chat uses the same host to finish recording its visibility.
        if (installed) {
          return installed
        }
        assertActive?.()
        await (assertActive
          ? context.runtime.ensureStructuredAgentSessionHost({
              refuseDuringShutdown: true,
              ...(withoutTab ? { deferMaintenanceUntilProvider: true } : {})
            })
          : context.runtime.ensureStructuredAgentSessionHost())
        assertActive?.()
        const host = getStructuredAgentSessionHost()
        if (!host) {
          throw new Error('structured_agent_session_unsupported')
        }
        installed = host
        return host
      },
      caller: operationCallerKey ? { callerKey: operationCallerKey } : structuredCallerFor(context),
      envelope: {
        sessionId,
        clientOperationId: attachOperationId ?? createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: null,
        // The host minted this id and supplies its fingerprint during preparation.
        payloadFingerprint: ''
      },
      worktree: `id:${worktreeId}`,
      agent,
      ...(seeded?.model ? { optionsMode: 'replace-model-selection' as const } : {}),
      ...(seeded ? { options: seeded } : {}),
      ...(tabId ? { tabId } : {}),
      ...(atRest ? { atRest: true as const } : {}),
      ...(firstMessage ? { firstMessage } : {}),
      ...(assertActive
        ? {
            assertActive,
            deferAccountPreparation: true as const,
            beforeDelivery: () => {
              assertActive()
              return true
            }
          }
        : {}),
      ...(signal ? { signal } : {}),
      activate
    })
    if (!created.ok) {
      if (requested && created.refusal.code === 'agent_session_conflict') {
        throw new AgentLaunchSessionAlreadyExistsError()
      }
      throw new AgentLaunchStructuredSessionRefusedError(
        created.refusal.code,
        created.refusal.message
      )
    }
    return {
      sessionId: created.value.sessionId,
      handle: structuredAgentSessionTabId(created.value.sessionId),
      fence: created.value.fence,
      ...(created.value.firstMessage ? { firstMessage: created.value.firstMessage } : {}),
      ...(created.value.tabId ? { tabId: created.value.tabId } : {})
    }
  }
  return async (args) => {
    if (!context.plugin?.onAgentLaunchPublished) {
      return create(args)
    }
    const { assertBackgroundChatCreateActive, trackBackgroundChatCreate } =
      await import('../../../agent-session/installation/structured-agent-session-runtime')
    const signal = context.signal
    const assertActive = () => {
      signal?.throwIfAborted()
      context.agentLaunchPolicy?.assertActive?.()
      assertBackgroundChatCreateActive()
    }
    return trackBackgroundChatCreate(() => create({ ...args, signal }, assertActive))
  }
}
