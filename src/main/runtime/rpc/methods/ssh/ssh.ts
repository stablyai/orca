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
import { defineMethod, InvalidArgumentError } from '../../core'
import {
  getPublicSshError,
  getPublicSshState
} from '../../../hosts/platform-probe/public-ssh-state'
import type {
  SshTarget as SshTargetRecord,
  SshTargetSummary
} from '../../../../../shared/remote-runtime/ssh/ssh-types'
import { isRemoteCliControlAllowed } from '../../../../../shared/remote-runtime/ssh/ssh-remote-cli-control'
import { normalizeSshConfigAlias } from '../../../../../shared/remote-runtime/ssh/ssh-config-alias'
import { isSshConfigSourcedTarget } from '../../../../../shared/remote-runtime/ssh/ssh-target-source'
import {
  SSH_EDITABLE_TARGET_FIELDS,
  type SshEditableTarget,
  type SshEditableTargetField,
  type SshEditableTargetInput,
  type SshTargetEnsureResult
} from '../../../../../shared/remote-runtime/ssh/ssh-target-management'
import {
  SshBrowseDir,
  SshConnect,
  SshTarget,
  SshTargetAdd,
  SshTargetUpdate
} from '../../../../../shared/rpc-contract/ssh/ssh-params'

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
    ...(generation === undefined ? {} : { generation }),
    connected: state?.status === 'connected',
    ...(state?.status === undefined ? {} : { connectionStatus: state.status }),
    ...(remotePlatform === undefined ? {} : { remotePlatform }),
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
    allowRemoteCliControl: source.allowRemoteCliControl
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
    ...toSshTargetSummary(target),
    ...(target.source === undefined ? {} : { source: target.source }),
    ...(isManagedOrcadSshTarget(target) ? { managedServer: true as const } : {})
  }
}

function registrationFields(target: SshEditableTargetInput): SshEditableTargetInput {
  return {
    ...pickSshEditableFields(target),
    host: normalizeSshConfigAlias(target.host),
    configHost: normalizeSshConfigAlias(target.configHost ?? target.host),
    allowRemoteCliControl: isRemoteCliControlAllowed(target)
  }
}

function ensureSshTarget(input: SshEditableTargetInput): SshTargetEnsureResult {
  const { add } = getRegisteredSshTargetMutations()
  const target = withExplicitRemoteCliControl(input)
  const requested = registrationFields(target)
  // Keep lookup and add synchronous on the owning runtime so concurrent retries cannot both insert.
  const matches = listRegisteredSshTargets().filter(
    (saved) =>
      normalizeSshConfigAlias(saved.host) === requested.host &&
      saved.port === requested.port &&
      saved.username === requested.username
  )
  const [existing] = matches
  if (!existing) {
    const { id, label } = add({ ...target, source: 'manual' }).target
    return { target: { id, label }, created: true }
  }

  const saved = registrationFields(existing)
  if (
    matches.length !== 1 ||
    isSshConfigSourcedTarget(existing) ||
    SSH_EDITABLE_TARGET_FIELDS.some((field) => saved[field] !== requested[field])
  ) {
    throw new InvalidArgumentError(
      'This SSH endpoint already has a conflicting registration. Review the saved SSH targets in Settings on the selected Orca runtime.'
    )
  }
  return { target: { id: existing.id, label: existing.label }, created: false }
}

export const SSH_METHODS = [
  defineMethod({
    name: 'ssh.getState',
    permission: 'workspace',
    share: 'not-shared',
    params: SshTarget,
    handler: (params) => ({
      state: getPublicSshState(getRegisteredSshState(params.targetId) ?? null)
    })
  }),
  defineMethod({
    name: 'ssh.connect',
    permission: 'host-admin',
    share: 'not-shared',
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
    params: null,
    // Legacy direct calls must preserve the HUB-private secret boundary too.
    handler: () => ({ targets: listRegisteredSshTargetSummaries() })
  }),
  defineMethod({
    name: 'ssh.listTargetSummaries',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    // Expose only display identity; SSH addresses, jump chains and credentials stay HUB-private.
    handler: () => ({ targets: listRegisteredSshTargetSummaries() })
  }),
  defineMethod({
    name: 'ssh.listRemovedTargetLabels',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: () => ({ labels: listRegisteredRemovedSshTargetLabels() })
  }),
  // Workspace callers can already edit this host's SSH config via terminals; target management grants equivalent power.
  defineMethod({
    name: 'ssh.listEditableTargets',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: () => ({ targets: listRegisteredSshTargets().map(toSshEditableTarget) })
  }),
  defineMethod({
    name: 'ssh.addTarget',
    permission: 'workspace',
    share: 'not-shared',
    params: SshTargetAdd,
    handler: (params) => {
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
    name: 'ssh.ensureTarget',
    permission: 'workspace',
    params: SshTargetAdd,
    handler: (params) => ensureSshTarget(params.target)
  }),
  defineMethod({
    name: 'ssh.updateTarget',
    permission: 'workspace',
    share: 'not-shared',
    params: SshTargetUpdate,
    handler: (params) => {
      // Replace semantics clear omitted optional fields, matching SSH settings.
      const updated = getRegisteredSshTargetMutations().update(params.targetId, {
        ...pickSshEditableFields(withExplicitRemoteCliControl(params.target)),
        source: 'manual'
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
    params: SshBrowseDir,
    handler: (params) => {
      const manager = getSshConnectionManager()
      if (!manager) {
        throw new SshTargetManagementUnservedError()
      }
      return browseSshDirectory(manager, params.targetId, params.dirPath)
    }
  })
]
