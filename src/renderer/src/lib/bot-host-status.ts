// What a bot host says of itself: its computer name and the capabilities its Orca has.
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import type { Bot } from '#shared/bot-types'
import { BOTS_SHARE_CONNECTION_SET_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { normalizeMachineName } from '#shared/remote-runtime/host-metadata/machine-name'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { relayedWslHostOf } from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  botHostHasCapability,
  pairedBotHostStatus,
  pinRuleOfCapabilities,
  type BotPinRule
} from './bot-host-capability'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

function pairedStatus(
  hostId: ExecutionHostId,
  statuses: RuntimeStatuses = readRuntimeStatuses()
): RuntimeStatus | null {
  return pairedBotHostStatus(hostId, statuses)
}

export function botHostMachineName(
  hostId: ExecutionHostId,
  state: Pick<AppState, 'runtimeEnvironments'>,
  statuses: RuntimeStatuses
): string | null {
  const parsed = parseRoutableExecutionHostId(hostId)
  if (parsed?.kind !== 'runtime') {
    return null
  }
  const entry = statuses.get(parsed.environmentId)
  // A paired machine's own WSL host is in no paired-server row; its status is read through its machine.
  if (relayedWslHostOf(hostId)) {
    return normalizeMachineName(entry?.status?.machineName) || null
  }
  const environment = state.runtimeEnvironments?.find((item) => item.id === parsed.environmentId)
  if (
    !environment ||
    isRuntimeHostContactRevoked(entry) ||
    (entry?.snapshot &&
      (entry.snapshot.verification !== 'verified' ||
        entry.snapshot.pairingRevision !== (environment.pairingRevision ?? environment.createdAt)))
  ) {
    return null
  }
  return normalizeMachineName(entry?.status?.machineName) || null
}

/** The host's own status: this app's runtime asked now, a paired server's as last verified. */
export async function readBotHostStatus(
  hostId: ExecutionHostId
): Promise<Pick<RuntimeStatus, 'machineName' | 'capabilities'> | null> {
  return parseRoutableExecutionHostId(hostId)?.kind === 'local'
    ? window.api.runtime.getStatus()
    : pairedStatus(hostId)
}

/** Whether the host's Orca has `capability`; this app's own runtime is this build, so it does. */
export function botHostHas(
  hostId: ExecutionHostId,
  capability: string,
  statuses?: RuntimeStatuses
): boolean {
  if (parseRoutableExecutionHostId(hostId)?.kind === 'local') {
    return true
  }
  return botHostHasCapability(hostId, capability, statuses ?? readRuntimeStatuses())
}

function runtimeEnvironmentId(hostId: ExecutionHostId): string | null {
  const parsed = parseRoutableExecutionHostId(hostId)
  return parsed?.kind === 'runtime' ? parsed.environmentId : null
}

const selectVerified = (entry: RuntimeEnvironmentStatus | undefined): boolean =>
  !isRuntimeHostContactRevoked(entry) && lastVerifiedRuntimeStatus(entry) != null

/** Whether the host's status is known: always for this app's runtime, once verified for a server. */
export function useBotHostVerified(hostId: ExecutionHostId): boolean {
  const verified = useRuntimeHostStatusSelector(runtimeEnvironmentId(hostId), selectVerified)
  return parseRoutableExecutionHostId(hostId)?.kind === 'local' || verified
}

/** `botHostHas`, kept current as the server's status changes. */
export function useBotHostHas(hostId: ExecutionHostId, capability: string): boolean {
  const has = useRuntimeHostStatusSelector(
    runtimeEnvironmentId(hostId),
    (entry) =>
      !isRuntimeHostContactRevoked(entry) &&
      lastVerifiedRuntimeStatus(entry)?.capabilities?.includes(capability) === true
  )
  return parseRoutableExecutionHostId(hostId)?.kind === 'local' || has
}

/** Whether this window may take the bot off one place: its owner may, a teammate on a host with the call. */
export function useMaySetBotConnection(bot: Pick<Bot, 'hostId' | 'shareViewer'>): boolean {
  const has = useBotHostHas(bot.hostId, BOTS_SHARE_CONNECTION_SET_CAPABILITY)
  return !bot.shareViewer || has
}

const selectPinRule = (entry: RuntimeEnvironmentStatus | undefined): BotPinRule =>
  isRuntimeHostContactRevoked(entry)
    ? null
    : pinRuleOfCapabilities(lastVerifiedRuntimeStatus(entry)?.capabilities, {
        sessionTabsOnly: isWebClientLocation()
      })

/** `botPinRule`, kept current as the server's status changes. */
export function useBotPinRule(bot: { hostId: ExecutionHostId } | null): BotPinRule {
  const rule = useRuntimeHostStatusSelector(
    bot ? runtimeEnvironmentId(bot.hostId) : null,
    selectPinRule
  )
  if (bot === null) {
    return null
  }
  return parseRoutableExecutionHostId(bot.hostId)?.kind === 'local' ? 'home' : rule
}

/** Whether `bot`'s host keeps its Home pinned first, kept current as the server's status changes. */
export function useBotHomeRuleApplies(bot: { hostId: ExecutionHostId } | null): boolean {
  return useBotPinRule(bot) !== null
}
