import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import {
  connectRegisteredSshTarget,
  getRegisteredSshState,
  getRegisteredSshTargetMutations,
  getSshConnectionManager,
  listRegisteredRemovedSshTargetLabels,
  listRegisteredSshTargets,
  SshTargetManagementUnservedError
} from '../../../../ssh/targets/ssh-target-registry'
import { isManagedOrcadSshTarget } from '../../../../ssh/targets/ssh-target-runtime-ownership'
import { browseSshDirectory } from '../../../../ssh/filesystem/ssh-remote-directory-browse'
import { defineMethod } from '../../core'
import {
  getPublicSshError,
  getPublicSshState
} from '../../../hosts/platform-probe/public-ssh-state'
import type {
  SshTarget as SshTargetRecord,
  SshTargetSummary
} from '#shared/remote-runtime/ssh/ssh-types'
import { isRemoteCliControlAllowed } from '#shared/remote-runtime/ssh/ssh-remote-cli-control'
import { isSharedWithPairedClients } from '#shared/remote-runtime/ssh/ssh-paired-client-sharing'
import type {
  SshEditableTarget,
  SshEditableTargetField,
  SshEditableTargetInput
} from '#shared/remote-runtime/ssh/ssh-target-management'
import {
  SshBrowseDir,
  SshConnect,
  SshTarget,
  SshTargetAdd,
  SshTargetSharing,
  SshTargetUpdate
} from '#shared/rpc-contract/ssh/ssh-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// Keep generation optional so older server rows still key by target id.
function toSshTargetSummary(
  target: SshTargetRecord
): SshTargetSummary & Pick<SshEditableTarget, 'managedServer'> {
  const { id, label, generation } = target
  const state = getRegisteredSshState(id)
  const remotePlatform = state?.remotePlatform
  return {
    id,
    label,
    ...(generation === undefined
      ? {}
      : ({ generation } satisfies AddedReplyField<SshTargetSummary, 'generation'>)),
    connected: state?.status === 'connected',
    ...(state?.status === undefined
      ? {}
      : ({ connectionStatus: state.status } satisfies AddedReplyField<
          SshTargetSummary,
          'connectionStatus'
        >)),
    ...(remotePlatform === undefined
      ? {}
      : ({ remotePlatform } satisfies AddedReplyField<SshTargetSummary, 'remotePlatform'>)),
    ...(isManagedOrcadSshTarget(target) ? { managedServer: true as const } : {})
  }
}

function listRegisteredSshTargetSummaries(): SshTargetSummary[] {
  return listRegisteredSshTargets().map(toSshTargetSummary)
}

// Allowlist editable fields so new/stray SshTarget keys cannot leak to paired clients; satisfies enforces parity.
function pickSshEditableFields(source: SshEditableTargetInput): SshEditableTargetInput {
  return {
    label: source.label,
    configHost: source.configHost,
    host: source.host,
    port: source.port,
    username: source.username,
    identityFile: source.identityFile,
    identityAgent: source.identityAgent,
    identitiesOnly: source.identitiesOnly,
    gssapiAuthentication: source.gssapiAuthentication,
    proxyCommand: source.proxyCommand,
    jumpHost: source.jumpHost,
    relayGracePeriodSeconds: source.relayGracePeriodSeconds,
    systemSshConnectionReuse: source.systemSshConnectionReuse,
    systemSshProxyConnectionReuse: source.systemSshProxyConnectionReuse,
    remoteRuntime: source.remoteRuntime,
    allowRemoteCliControl: source.allowRemoteCliControl,
    relayToPairedClients: source.relayToPairedClients
  } satisfies Record<SshEditableTargetField, unknown>
}

// Send/save an explicit boolean for clients predating the default flip, which read omission as off.
function withExplicitRemoteCliControl(input: SshEditableTargetInput): SshEditableTargetInput {
  return { ...input, allowRemoteCliControl: input.allowRemoteCliControl ?? false }
}

function toSshEditableTarget(target: SshTargetRecord): SshEditableTarget {
  return {
    ...pickSshEditableFields(target),
    allowRemoteCliControl: isRemoteCliControlAllowed(target),
    relayToPairedClients: isSharedWithPairedClients(target),
    ...toSshTargetSummary(target),
    ...(target.source === undefined ? {} : { source: target.source }),
    ...(isManagedOrcadSshTarget(target) ? { managedServer: true as const } : {})
  }
}

export const SSH_METHODS = [
  defineMethod({
    name: 'ssh.getState',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: SshTarget,
    handler: (params) => ({
      state: getPublicSshState(getRegisteredSshState(params.targetId) ?? null)
    })
  }),
  defineMethod({
    name: 'ssh.connect',
    permission: 'host-admin',
    share: 'not-shared',
    // SSH targets belong to the host that holds them; untargeted calls stay the Mac's own, as on the desktop.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: SshConnect,
    handler: async (params) => {
      try {
        const state = await connectRegisteredSshTarget(params.targetId, {
          automatic: params.automatic === true
        })
        return { state: getPublicSshState(state) }
      } catch {
        const state = getRegisteredSshState(params.targetId)
        throw new Error(getPublicSshError(state?.status ?? 'error'))
      }
    }
  }),
  defineMethod({
    name: 'ssh.listTargets',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    // Legacy direct calls must preserve the HUB-private secret boundary too.
    handler: () => ({ targets: listRegisteredSshTargetSummaries() })
  }),
  defineMethod({
    name: 'ssh.listTargetSummaries',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    // Expose only display identity; SSH addresses, jump chains and credentials stay HUB-private.
    handler: () => ({ targets: listRegisteredSshTargetSummaries() })
  }),
  defineMethod({
    name: 'ssh.listRemovedTargetLabels',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: () => ({ labels: listRegisteredRemovedSshTargetLabels() })
  }),
  // Workspace callers can already edit this host's SSH config via terminals; target management grants equivalent power.
  defineMethod({
    name: 'ssh.listEditableTargets',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (): RpcResultByMethod['ssh.listEditableTargets'] => ({
      targets: listRegisteredSshTargets().map(toSshEditableTarget)
    })
  }),
  defineMethod({
    name: 'ssh.addTarget',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SshTargetAdd,
    handler: (params): RpcResultByMethod['ssh.addTarget'] => {
      const result = getRegisteredSshTargetMutations().add({
        ...withExplicitRemoteCliControl(params.target),
        source: 'manual'
      })
      return {
        target: toSshEditableTarget(result.target),
        repoReadoptions: result.repoReadoptions
      }
    }
  }),
  defineMethod({
    name: 'ssh.updateTarget',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SshTargetUpdate,
    handler: (params) => {
      const current = listRegisteredSshTargets().find((target) => target.id === params.targetId)
      // Replace semantics clear omitted optional fields, matching SSH settings.
      const updated = getRegisteredSshTargetMutations().update(params.targetId, {
        ...pickSshEditableFields(withExplicitRemoteCliControl(params.target)),
        // A client that predates sharing omits it, and must not share a host its owner keeps private.
        relayToPairedClients: params.target.relayToPairedClients ?? current?.relayToPairedClients,
        source: 'manual'
      })
      if (!updated) {
        throw new Error(`SSH target not found: ${params.targetId}`)
      }
      return { target: toSshEditableTarget(updated) }
    }
  }),
  defineMethod({
    name: 'ssh.setTargetSharing',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SshTargetSharing,
    handler: (params): RpcResultByMethod['ssh.setTargetSharing'] => {
      const updated = getRegisteredSshTargetMutations().update(params.targetId, {
        relayToPairedClients: params.shared
      })
      if (!updated) {
        throw new Error(`SSH target not found: ${params.targetId}`)
      }
      return { target: toSshEditableTarget(updated) }
    }
  }),
  defineMethod({
    name: 'ssh.removeTarget',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SshTarget,
    handler: async (params) => {
      await getRegisteredSshTargetMutations().remove(params.targetId)
      return { removed: true }
    }
  }),
  defineMethod({
    name: 'ssh.browseDir',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SshBrowseDir,
    handler: (params): Promise<RpcResultByMethod['ssh.browseDir']> => {
      const manager = getSshConnectionManager()
      if (!manager) {
        throw new SshTargetManagementUnservedError()
      }
      return browseSshDirectory(manager, params.targetId, params.dirPath)
    }
  })
]
