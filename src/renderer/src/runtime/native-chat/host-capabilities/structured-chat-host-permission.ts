import { useCallback, useEffect, useState } from 'react'
import { agentChatPermissionModes } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { newChatPermissionModeForSettings } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  chatPermissionHostVerdict,
  hostSettingsApplyChatPermissionModes,
  legacyHostChatPermissionMode,
  type ChatPermissionHostVerdict
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-host-support'
import { AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/options/permissions/agent-session-permission-modes-capability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'
import { isRuntimeHostKnownUnreachable } from '../../hosts/connections/runtime-host-connection-state'
import { subscribeRuntimeHostContactRegained } from '../../hosts/connections/runtime-host-contact-regained'
import { answersAsTeammateDevice } from '../../hosts/teammate-views/teammate-view-environment'

/** `unverified` and `unreachable` both hold the chat until the host confirms permissions. */
export type StructuredChatHostPermissionVerdict =
  | ChatPermissionHostVerdict
  | { kind: 'unverified' }
  | { kind: 'unreachable'; knownDown?: true }

const HOST_PERMISSION_READ_TIMEOUT_MS = 15_000
/** How often a held chat asks again: the host's Agent Permissions can change with no reconnect. */
const HELD_RECHECK_MS = 30_000

/** The mode this client asks new chats to start in; on a paired host that predates per-chat modes
 *  it is the only stated intent, since that host keeps none. */
function requestedChatPermissionMode(agent: string): unknown {
  return newChatPermissionModeForSettings(agent, useAppStore.getState().settings)
}

/**
 * Whether a chat on `target` may start or take a turn without running with more access than this
 * client asks for. A paired host that does not apply per-chat modes runs its Agent Permissions.
 */
export async function readStructuredChatHostPermissionVerdict(
  target: RuntimeClientTarget,
  agent: string,
  requested: unknown = requestedChatPermissionMode(agent)
): Promise<StructuredChatHostPermissionVerdict> {
  // Every host that takes shares applies per-chat modes (they predate sharing), reached or away.
  if (
    target.kind === 'local' ||
    !agentChatPermissionModes(agent) ||
    answersAsTeammateDevice(target)
  ) {
    return { kind: 'allowed' }
  }
  if (isRuntimeHostKnownUnreachable(readRuntimeHostStatusEntry(target.environmentId)?.snapshot)) {
    return { kind: 'unreachable', knownDown: true }
  }
  const advertised = await runtimeEnvironmentSupportsCapability(
    target.environmentId,
    AGENT_SESSION_PERMISSION_MODES_RUNTIME_CAPABILITY,
    HOST_PERMISSION_READ_TIMEOUT_MS
  ).catch((error) =>
    isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))
      ? ('unreachable' as const)
      : false
  )
  if (advertised === 'unreachable') {
    return { kind: 'unreachable' }
  }
  if (advertised) {
    return { kind: 'allowed' }
  }
  let settings: unknown
  try {
    const result = await callRuntimeRpc<{ settings?: unknown }>(target, 'settings.get', undefined, {
      timeoutMs: HOST_PERMISSION_READ_TIMEOUT_MS
    })
    settings = result.settings
  } catch (error) {
    return {
      kind: isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))
        ? 'unreachable'
        : 'unverified'
    }
  }
  return chatPermissionHostVerdict({
    agent,
    hostAppliesModes: hostSettingsApplyChatPermissionModes(settings),
    legacyMode: legacyHostChatPermissionMode(agent, settings),
    requested
  })
}

/** Recheck on contact or mode changes, and every 30s while held unless the host is known down. */
export function useStructuredChatHostPermissionVerdict(
  target: RuntimeClientTarget,
  agent: string
): (
  | Exclude<StructuredChatHostPermissionVerdict, { kind: 'unreachable' }>
  | { kind: 'checking' }
) & {
  checkAgain: () => void
} {
  const gated = target.kind === 'environment' && agentChatPermissionModes(agent) !== null
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const requested = useAppStoreKey('settings', (settings) =>
    newChatPermissionModeForSettings(agent, settings)
  )
  const [contact, setContact] = useState(0)
  // Contact keys fresh probes: restarted hosts can be older, so pre-restart permission proof cannot stand.
  const key = `${environmentId ?? 'local'}\0${agent}\0${String(requested)}\0${contact}`
  const [answer, setAnswer] = useState<{
    key: string
    verdict: StructuredChatHostPermissionVerdict
  } | null>(null)
  // Not in the key: a held chat stays held while it asks again.
  const [recheck, setRecheck] = useState(0)
  const checkAgain = useCallback(() => setRecheck((n) => n + 1), [])
  const verdict = answer?.key === key ? answer.verdict : null
  const needsRecheck =
    verdict !== null &&
    verdict.kind !== 'allowed' &&
    !(verdict.kind === 'unreachable' && verdict.knownDown)
  useEffect(() => {
    if (!needsRecheck) {
      return
    }
    const timer = setTimeout(() => setRecheck((n) => n + 1), HELD_RECHECK_MS)
    return () => clearTimeout(timer)
  }, [answer, needsRecheck])
  useEffect(() => {
    if (!gated || environmentId === null) {
      return
    }
    return subscribeRuntimeHostContactRegained(environmentId, () => setContact((n) => n + 1))
  }, [environmentId, gated])
  useEffect(() => {
    if (!gated || environmentId === null) {
      return
    }
    let cancelled = false
    void readStructuredChatHostPermissionVerdict(
      { kind: 'environment', environmentId },
      agent,
      requested
    ).then((verdict) => {
      if (!cancelled) {
        setAnswer({ key, verdict })
      }
    })
    return () => {
      cancelled = true
    }
  }, [agent, contact, environmentId, gated, key, recheck, requested])
  if (!gated) {
    return { kind: 'allowed', checkAgain }
  }
  if (!verdict || verdict.kind === 'unreachable') {
    return { kind: 'checking', checkAgain }
  }
  return { ...verdict, checkAgain }
}
