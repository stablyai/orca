import { requireStructuredSessionHost } from '../structured-sessions/creation/structured-agent-session-gate'
import { findOwnAgentCli } from '../../../../agent-cli-update/agent-cli-own-install'
import { installedVersion } from '../../../../agent-cli-update/agent-cli-installed-version'
import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
// Updates for the user's own agent CLIs, checked and run on the host they are installed on.

import { captureAgentCliPolicy } from '../../../../orca-profiles/cloud-auth/active-team-capabilities'
import { AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  AgentCliConsentGetParams,
  AgentCliConsentSetParams,
  AgentCliAutoPlanParams,
  AgentCliAutoRunParams,
  AgentCliAutoResultParams,
  AgentCliUpdateCheckParams,
  AgentCliUpdateRunParams
} from '../../../../../shared/rpc-contract/host-management/agent-cli-update-params'
import {
  checkAgentCliUpdates,
  onAgentCliUpdateFinished,
  runAgentCliUpdate
} from '../../../../agent-cli-update/agent-cli-update-service'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'
import { isConsentDesktop } from './agent-cli-consent-desktop'
import { agentCliConsentOwner } from '../../../host-runtime-capabilities'
import { agentCliAutoUpdate } from '../../../construction/runtime-agent-cli-auto-update'
import {
  prepareAgentCliConsent,
  readAgentCliConsent
} from '../../../../agent-cli-update/agent-cli-consent'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

function consentOwner(context: RpcContext) {
  if (!isConsentDesktop(context)) {
    throw new Error('Agent CLI consent requires the desktop app')
  }
  const owner = agentCliConsentOwner(context.runtime)
  if (!owner) {
    throw new Error('Agent CLI consent unavailable')
  }
  return owner
}

// Older phones have no finish-event listener and consume lost-run reconciliation on one check; wait
// up to half their 2-minute check timeout so normal updates answer with the post-update state.
const LEGACY_MOBILE_UPDATE_WAIT_MS = 60_000

export const AGENT_CLI_UPDATE_METHODS = [
  defineMethod({
    name: 'agentCliUpdate.consentGet',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentCliConsentGetParams,
    handler: (_params, context): Promise<RpcResultByMethod['agentCliUpdate.consentGet']> =>
      readAgentCliConsent(consentOwner(context)).then(
        async (consent): Promise<RpcResultByMethod['agentCliUpdate.consentGet']> => {
          if (context.caller?.kind !== 'desktop') {
            return consent
          }
          const { runtime } = context
          const installationId =
            getPublishedHostDescriptor(runtime.parts.host.getRuntimeId())?.installationId ??
            (await runtime.parts.host.readStoreInstallationId())
          return { ...consent, installationId }
        }
      )
  }),
  defineMethod({
    name: 'agentCliUpdate.consentSet',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentCliConsentSetParams,
    handler: async (
      { mode, expectedRevision },
      context
    ): Promise<RpcResultByMethod['agentCliUpdate.consentSet']> => {
      const owner = consentOwner(context)
      const save = prepareAgentCliConsent(
        owner.store,
        { agentCliUpdateMode: mode },
        { owner, expectedRevision }
      )
      await save()
      return readAgentCliConsent(owner)
    }
  }),
  defineMethod({
    name: 'agentCliUpdate.autoPlan',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentCliAutoPlanParams,
    handler: async (_params, { runtime }) => {
      const fence = captureAgentCliPolicy()
      return (await agentCliAutoUpdate(runtime).get()).autoPlan(fence)
    }
  }),
  defineMethod({
    name: 'agentCliUpdate.autoRun',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentCliAutoRunParams,
    handler: async (params, { runtime }) => {
      const fence = captureAgentCliPolicy()
      return (await agentCliAutoUpdate(runtime).get()).autoRun(params, fence)
    }
  }),
  defineMethod({
    name: 'agentCliUpdate.autoReceipts',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, context) => {
      consentOwner(context)
      return (await agentCliAutoUpdate(context.runtime).get()).receipts()
    }
  }),
  defineMethod({
    name: 'agentCliUpdate.autoResult',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentCliAutoResultParams,
    handler: async (params, { runtime }) =>
      (await agentCliAutoUpdate(runtime).get()).autoResult(params.requestId)
  }),
  defineMethod({
    name: 'agentCliUpdate.check',
    permission: 'workspace',
    share: 'not-shared',
    // Phones gate their agent CLI rows on agent-cli-update.mobile.v1. A run joins one already going.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentCliUpdateCheckParams,
    handler: (
      { agents, refreshModelList },
      context
    ): Promise<RpcResultByMethod['agentCliUpdate.check']> => {
      const { runtime, clientKind, pairedDeviceParentId, clientCapabilities } = context
      const { capabilitySource, signal } = context
      const hasFinishEvent = (capabilities: readonly string[] | undefined) =>
        capabilities?.includes(AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY) === true
      // Relayed phones have runtime.clientEvents.subscribe intercepted by their parent desktop, so
      // they never receive a remote server's agentCliUpdateFinished events; direct older phones lack it.
      const relayedPhone = clientKind === 'mobile' && pairedDeviceParentId !== undefined
      const waitForRunningUpdatesMs =
        clientKind === 'mobile' &&
        (relayedPhone || !hasFinishEvent(capabilitySource?.current ?? clientCapabilities))
          ? LEGACY_MOBILE_UPDATE_WAIT_MS
          : undefined
      // Reconnecting newer phones over relay pipeline runtime.clientCapabilities.update beside early
      // RPCs; stop waiting immediately if the socket advertises finish-event support mid-wait.
      let cancelWait: AbortController | undefined
      let stopObserving: (() => void) | undefined
      if (waitForRunningUpdatesMs !== undefined && !relayedPhone && capabilitySource) {
        cancelWait = new AbortController()
        stopObserving = capabilitySource.observe(() => {
          if (hasFinishEvent(capabilitySource.current)) {
            cancelWait?.abort()
          }
        })
        if (hasFinishEvent(capabilitySource.current)) {
          cancelWait.abort()
        }
      }
      const check = checkAgentCliUpdates(
        runtime.parts.host.requireStore().getSettings(),
        agents,
        refreshModelList || waitForRunningUpdatesMs !== undefined
          ? {
              ...(refreshModelList ? { refreshModelList: true } : {}),
              ...(waitForRunningUpdatesMs !== undefined
                ? { waitForRunningUpdatesMs, signal, cancelWait: cancelWait?.signal }
                : {})
            }
          : undefined
      ).then(async (answer): Promise<RpcResultByMethod['agentCliUpdate.check']> => {
        // Only a client that can choose Auto-update in Settings is told to.
        const owner =
          answer.updates.length > 0 && isConsentDesktop(context)
            ? agentCliConsentOwner(runtime)
            : undefined
        if (!owner) {
          return answer
        }
        const { markAutomaticOnceChosen } =
          await import('../../../../agent-cli-update/agent-cli-automatic-once-chosen')
        return { ...answer, updates: await markAutomaticOnceChosen(owner, answer.updates) }
      })
      return stopObserving ? check.finally(stopObserving) : check
    }
  }),
  defineMethod({
    name: 'agentCliUpdate.run',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentCliUpdateRunParams,
    handler: (
      { agent, sessionId, retryMessageId },
      ctx
    ): Promise<RpcResultByMethod['agentCliUpdate.run']> => {
      const settings = ctx.runtime.parts.host.requireStore().getSettings()
      const host = sessionId ? requireStructuredSessionHost(ctx, sessionId) : null
      const update = retryMessageId
        ? findOwnAgentCli(agent, settings).then(async (cli) => {
            const version = cli && (await installedVersion(agent, cli, 'fresh'))
            return version
              ? { ok: true as const, version }
              : { ok: false as const, output: "Couldn't verify update" }
          })
        : runAgentCliUpdate(agent, settings)
      if (host && sessionId) {
        void host.restartResume.continueAfterClaudeUpdate(sessionId, update, retryMessageId)
      }
      return update
    }
  }),
  // Names each agent whose update finished, so every client checks again.
  defineStreamingMethod({
    name: 'agentCliUpdate.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, ctx, emit) => {
      let dispose = (): void => {}
      const frame = ctx.requestId ? `:${ctx.requestId}` : ''
      const stream = bindStructuredAgentSessionStream(
        ctx,
        `agentCliUpdate:${ctx.connectionId ?? 'local'}${frame}`,
        () => dispose()
      )
      if (stream.isClosed()) {
        return
      }
      dispose = onAgentCliUpdateFinished((agent) => {
        if (!stream.isClosed()) {
          emit({ agent })
        }
      })
      // Tells the client the stream is open.
      emit({ agent: null })
    }
  })
] as const
