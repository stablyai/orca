import {
  useAppStateViewActive,
  useAppViewExternalStore
} from '@/store/retained-views/app-state-view'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY } from '#shared/agent-session/options/permissions/agent-session-permission-modes-capability'
import type { StructuredAgentSessionHostCapabilityState } from '#shared/agent-session/capabilities/structured-agent-session-host-capability'
import { useEffect, useState } from 'react'
import { AGENT_SESSION_CONVERSATION_STOP_RUNTIME_CAPABILITY } from '#shared/agent-session/lifecycle/stopping/agent-session-stop-capabilities'
import {
  AGENT_SESSION_QUEUED_COMMANDS_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_EDIT_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_REORDER_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_IMAGE_EDIT_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_SKILLS_EDIT_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_SEND_FINGERPRINT_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGE_DELETE_FINGERPRINT_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY,
  AGENT_SESSION_REWIND_COMPACTION_RUNTIME_CAPABILITY,
  AGENT_SESSION_REWIND_FILES_RUNTIME_CAPABILITY,
  AGENT_SESSION_REWIND_RECOVERY_CAPABILITY
} from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  ensureLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilityObservation
} from '../../hosts/capabilities/local-runtime-capabilities'
import {
  runtimeEnvironmentSupportsCapabilities,
  runtimeEnvironmentSupportsCapability
} from '../../rpc/compatibility/runtime-capability-proof'
import { subscribeRuntimeHostContactRegained } from '../../hosts/connections/runtime-host-contact-regained'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'

export function structuredAgentSessionHostKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
}

/** Displays the existing host status; connection lifecycle owns probing. */
export function useStructuredAgentSessionOwnPermissionState(
  target: RuntimeClientTarget | null
): StructuredAgentSessionHostCapabilityState {
  const viewActive = useAppStateViewActive()
  const capability = AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  // Select the verdict, not the map: unrelated host flips must not rerender every chat.
  const remote = useRuntimeHostStatusViewSelector(
    environmentId,
    (entry): StructuredAgentSessionHostCapabilityState => {
      const status = isRuntimeHostContactRevoked(entry) ? null : lastVerifiedRuntimeStatus(entry)
      return status
        ? status.capabilities?.includes(capability)
          ? 'supported'
          : 'unsupported'
        : 'unknown'
    }
  )
  const local = useAppViewExternalStore(
    subscribeLocalRuntimeCapabilityObservation,
    () => localCapabilityState(capability),
    () => 'unknown' as const
  )
  useEffect(() => {
    if (viewActive && target?.kind === 'local') {
      void ensureLocalRuntimeCapabilities()
    }
  }, [target?.kind, viewActive])
  return !target ? 'unknown' : environmentId === null ? local : remote
}

/** Whether the session's host advertises `capability`. A failed probe stays `unknown` and a remote
 *  host is asked again each time this client regains contact with it. When `requireCurrentContact`
 *  is true, remote hosts read the last verified status with 0 probes (cleared only if revoked). */
export function useStructuredAgentSessionHostCapabilityState(
  target: RuntimeClientTarget | null,
  capability: RuntimeCapability,
  requireCurrentContact = false,
  optional = false
): StructuredAgentSessionHostCapabilityState {
  const key = target ? structuredAgentSessionHostKey(target) : null
  const [contact, setContact] = useState(0)
  const [answer, setAnswer] = useState<{
    key: string | null
    state: StructuredAgentSessionHostCapabilityState
  }>(() => ({
    key,
    state: target?.kind === 'local' ? localCapabilityState(capability) : 'unknown'
  }))
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const current = useRuntimeHostStatusViewSelector(
    requireCurrentContact ? environmentId : null,
    (entry): StructuredAgentSessionHostCapabilityState => {
      const status = isRuntimeHostContactRevoked(entry) ? null : lastVerifiedRuntimeStatus(entry)
      return !status
        ? 'unknown'
        : status.capabilities?.includes(capability)
          ? 'supported'
          : 'unsupported'
    }
  )
  useEffect(() => {
    if (environmentId === null || requireCurrentContact) {
      return
    }
    return subscribeRuntimeHostContactRegained(environmentId, () => setContact((n) => n + 1))
  }, [environmentId, requireCurrentContact])
  useEffect(() => {
    if (key === null || (requireCurrentContact && environmentId !== null)) {
      return
    }
    let cancelled = false
    const probe: Promise<StructuredAgentSessionHostCapabilityState> =
      environmentId === null
        ? ensureLocalRuntimeCapabilities().then(() => localCapabilityState(capability))
        : optional
          ? runtimeEnvironmentSupportsCapabilities(environmentId, [capability], undefined, [
              capability
            ]).then(([supported]) => (supported ? 'supported' : 'unsupported'))
          : runtimeEnvironmentSupportsCapability(environmentId, capability).then((supported) =>
              supported ? 'supported' : 'unsupported'
            )
    void probe
      .catch((): StructuredAgentSessionHostCapabilityState => 'unknown')
      .then((state) => {
        if (!cancelled) {
          setAnswer((current) =>
            current.key === key && current.state === state ? current : { key, state }
          )
        }
      })
    return () => {
      cancelled = true
    }
  }, [capability, contact, environmentId, key, optional, requireCurrentContact])
  return requireCurrentContact && environmentId !== null
    ? current
    : answer.key === key
      ? answer.state
      : target?.kind === 'local'
        ? localCapabilityState(capability)
        : 'unknown'
}

function localCapabilityState(
  capability: RuntimeCapability
): StructuredAgentSessionHostCapabilityState {
  const capabilities = readLocalRuntimeCapabilitiesOrUnknown()
  return capabilities === null
    ? 'unknown'
    : capabilities.includes(capability)
      ? 'supported'
      : 'unsupported'
}

/** Whether the session's host advertises `capability`. False until the host has said so, and for
 *  a failed probe: an older host is handled as it always was. */
export function useStructuredAgentSessionHostCapability(
  target: RuntimeClientTarget,
  capability: RuntimeCapability,
  optional = false
): boolean {
  return (
    useStructuredAgentSessionHostCapabilityState(target, capability, false, optional) ===
    'supported'
  )
}

/** Whether the host takes a Stop naming no turn: the only Stop before the provider opens one. */
export function useStructuredAgentSessionHostStopsConversation(
  target: RuntimeClientTarget
): boolean {
  return useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_CONVERSATION_STOP_RUNTIME_CAPABILITY
  )
}

/** Whether the host settles a rewind left in doubt on the next send, agent running or not: only
 *  then may a client offer a rewind, which hands an in-doubt prompt back for that send. */
export function useStructuredAgentSessionHostRecoversRewindOnSend(
  target: RuntimeClientTarget
): boolean {
  return useStructuredAgentSessionHostCapability(target, AGENT_SESSION_REWIND_RECOVERY_CAPABILITY)
}

/** Whether the host snapshots workspace files per turn and accepts `restoreFiles` on rewind. */
export function useStructuredAgentSessionHostRewindsFiles(target: RuntimeClientTarget): boolean {
  return useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_REWIND_FILES_RUNTIME_CAPABILITY,
    true
  )
}

/** Whether the host cuts a rewind to a `/compact` message ahead of its compaction. */
export function useStructuredAgentSessionHostRewindsCompaction(
  target: RuntimeClientTarget
): boolean {
  return useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_REWIND_COMPACTION_RUNTIME_CAPABILITY,
    true
  )
}

/** Whether the host holds mid-turn sends as drafts: only then may a client send `delivery`. The
 *  published cards and their queuedMessage actions are not gated on it. */
export function useStructuredAgentSessionHostQueuesMessages(target: RuntimeClientTarget): boolean {
  return useStructuredAgentSessionHostQueuesMessagesState(target) === 'supported'
}

/** Three-state: only `supported` lets a send ask to be queued; `unknown` holds nothing back. */
export function useStructuredAgentSessionHostQueuesMessagesState(
  target: RuntimeClientTarget
): StructuredAgentSessionHostCapabilityState {
  return useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY
  )
}

/** Whether the host holds a /compact sent while the agent works as a queued card: only then may
 *  a client send the command's `delivery`, and only where it also renders the queue's cards. */
export function useStructuredAgentSessionHostQueuesCommands(target: RuntimeClientTarget): boolean {
  return useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_QUEUED_COMMANDS_RUNTIME_CAPABILITY
  )
}

/** Whether the host edits a queued card in place and holds it from delivery while edited. Until
 *  it says so, and against an older host, a card offers no Edit. */
export function useStructuredAgentSessionHostEditsQueuedMessages(
  target: RuntimeClientTarget
): boolean {
  return useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_QUEUED_MESSAGE_EDIT_RUNTIME_CAPABILITY
  )
}

/** Whether Save may send a queued card's image set; against an older host the edit is text only. */
export function useStructuredAgentSessionHostEditsQueuedImages(
  target: RuntimeClientTarget
): boolean {
  return useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_QUEUED_MESSAGE_IMAGE_EDIT_RUNTIME_CAPABILITY
  )
}

/** Whether queue order can be changed by message ID on the execution host. */
export function useStructuredAgentSessionHostReordersQueuedMessages(
  target: RuntimeClientTarget
): boolean {
  return useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_QUEUED_MESSAGE_REORDER_RUNTIME_CAPABILITY
  )
}

/** The API runtime owns Chat settings; on web the local API forwards to the active paired host. */
export function useChatSettingsOwnPermissions(): boolean {
  return useStructuredAgentSessionOwnPermissionState({ kind: 'local' }) === 'supported'
}

export function useStructuredAgentSessionHostEditsQueuedSkills(
  target: RuntimeClientTarget
): boolean {
  return useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_QUEUED_MESSAGE_SKILLS_EDIT_RUNTIME_CAPABILITY
  )
}

/** Whether Send may name the draft text it was pressed on; an older host takes only the card's id. */
export function useStructuredAgentSessionHostChecksQueuedSendText(
  target: RuntimeClientTarget
): boolean {
  return useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_QUEUED_MESSAGE_SEND_FINGERPRINT_RUNTIME_CAPABILITY,
    true
  )
}

/** Whether replacement Delete may name the draft text it replaces; an older host takes only the card's id. */
export function useStructuredAgentSessionHostChecksQueuedDeleteText(
  target: RuntimeClientTarget
): boolean {
  return useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_QUEUED_MESSAGE_DELETE_FINGERPRINT_RUNTIME_CAPABILITY,
    true
  )
}
