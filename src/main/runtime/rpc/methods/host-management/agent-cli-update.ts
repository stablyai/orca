import { getPublishedHostDescriptor } from '../../../hosts/platform-probe/host-descriptor'
// Updates for the user's own agent CLIs, checked and run on the host they are installed on.

import { captureAgentCliPolicy } from '../../../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  AgentCliConsentGetParams,
  AgentCliConsentSetParams,
  AgentCliAutoPlanParams,
  AgentCliAutoRunParams,
  AgentCliAutoResultParams,
  AgentCliUpdateCheckParams,
  AgentCliUpdateRunParams,
  AgentCliVersionsParams
} from '../../../../../shared/rpc-contract/host-management/agent-cli-update-params'
import {
  checkAgentCliUpdates,
  onAgentCliUpdateFinished,
  runAgentCliUpdate
} from '../../../../agent-cli-update/agent-cli-update-service'
import { readInstalledAgentVersions } from '../../../../agent-cli-update/agent-cli-installed-versions'
import { getPreflightWslTarget } from '../../../../ipc/preflight/preflight-runtime-target'
import type { AgentCliVersionsResult } from '../../../../../shared/agent-launch/installation/agent-cli-update'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { agentCliConsentOwner } from '../../../host-runtime-capabilities'
import {
  prepareAgentCliConsent,
  readAgentCliConsent
} from '../../../../agent-cli-update/agent-cli-consent'

export function isConsentDesktop(context: RpcContext) {
  const { callerScope, caller, clientKind, plugin, orchestrationCaller } = context
  return !(
    plugin ||
    clientKind === 'mobile' ||
    orchestrationCaller !== undefined ||
    !isPersonCaller(context) ||
    !(
      (callerScope?.kind === 'owner' && caller?.kind === 'desktop') ||
      (callerScope?.kind === 'runtime-paired' &&
        !callerScope.browser &&
        caller?.kind === 'paired-device')
    )
  )
}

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

export const AGENT_CLI_UPDATE_METHODS = [
  defineMethod({
    name: 'agentCliUpdate.consentGet',
    permission: 'host-admin',
    share: 'not-shared',
    params: AgentCliConsentGetParams,
    handler: (_params, context) =>
      readAgentCliConsent(consentOwner(context)).then(async (consent) => {
        if (context.caller?.kind !== 'desktop') {
          return consent
        }
        const { runtime } = context
        const installationId =
          getPublishedHostDescriptor(runtime.getRuntimeId())?.installationId ??
          (await runtime.readStoreInstallationId())
        return { ...consent, installationId }
      })
  }),
  defineMethod({
    name: 'agentCliUpdate.consentSet',
    permission: 'host-admin',
    share: 'not-shared',
    params: AgentCliConsentSetParams,
    handler: async ({ mode, expectedRevision }, context) => {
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
    params: AgentCliAutoPlanParams,
    handler: async (_params, { runtime }) => {
      const fence = captureAgentCliPolicy()
      return (await runtime.agentCliAutoUpdate().get()).autoPlan(fence)
    }
  }),
  defineMethod({
    name: 'agentCliUpdate.autoRun',
    permission: 'host-admin',
    share: 'not-shared',
    params: AgentCliAutoRunParams,
    handler: async (params, { runtime }) => {
      const fence = captureAgentCliPolicy()
      return (await runtime.agentCliAutoUpdate().get()).autoRun(params, fence)
    }
  }),
  defineMethod({
    name: 'agentCliUpdate.autoReceipts',
    permission: 'host-admin',
    share: 'not-shared',
    params: null,
    handler: async (_params, context) => {
      consentOwner(context)
      return (await context.runtime.agentCliAutoUpdate().get()).receipts()
    }
  }),
  defineMethod({
    name: 'agentCliUpdate.autoResult',
    permission: 'host-admin',
    share: 'not-shared',
    params: AgentCliAutoResultParams,
    handler: async (params, { runtime }) =>
      (await runtime.agentCliAutoUpdate().get()).autoResult(params.requestId)
  }),
  defineMethod({
    name: 'agentCliUpdate.check',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentCliUpdateCheckParams,
    handler: ({ agents, refreshModelList }, { runtime }) =>
      checkAgentCliUpdates(
        runtime.requireStore().getSettings(),
        agents,
        refreshModelList ? { refreshModelList: true } : undefined
      )
  }),
  defineMethod({
    name: 'agentCliUpdate.versions',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentCliVersionsParams,
    handler: async ({ agents, fresh, wsl }, { runtime }): Promise<AgentCliVersionsResult> => {
      // Without a named runtime, the one this host's own agent list is detected in; SSH hosts are never read.
      const host = wsl === undefined ? await runtime.resolveAgentDetectionHost(undefined) : null
      if (host?.kind === 'ssh') {
        return { versions: {}, missing: [] }
      }
      const target =
        process.platform !== 'win32' ? null : host ? getPreflightWslTarget(host.context) : wsl
      return readInstalledAgentVersions(agents, runtime.requireStore().getSettings(), {
        fresh,
        wsl: target
      })
    }
  }),
  defineMethod({
    name: 'agentCliUpdate.run',
    permission: 'host-admin',
    share: 'not-shared',
    params: AgentCliUpdateRunParams,
    handler: ({ agent }, { runtime }) =>
      runAgentCliUpdate(agent, runtime.requireStore().getSettings())
  }),
  // Names each agent whose update finished, so every client checks again.
  defineStreamingMethod({
    name: 'agentCliUpdate.subscribe',
    permission: 'workspace',
    share: 'not-shared',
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
