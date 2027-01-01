// What a bot host's Orca can do, read from the host statuses alone so store slices can ask too.
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  BOTS_HOME_PIN_RUNTIME_CAPABILITY,
  BOTS_HOME_PIN_SESSION_TABS_SIDE_CHATS_RUNTIME_CAPABILITY,
  BOTS_HOME_PIN_SIDE_CHATS_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

/** A paired server's last verified status; null for this app's own runtime, before it is known, or once revoked. */
export function pairedBotHostStatus(
  hostId: ExecutionHostId,
  statuses: RuntimeStatuses
): RuntimeStatus | null {
  const parsed = parseRoutableExecutionHostId(hostId)
  if (parsed?.kind !== 'runtime') {
    return null
  }
  const entry = statuses.get(parsed.environmentId)
  return isRuntimeHostContactRevoked(entry) ? null : (lastVerifiedRuntimeStatus(entry) ?? null)
}

/** Whether the host's Orca has `capability`; this app's own runtime is this build, so it does. */
export function botHostHasCapability(
  hostId: ExecutionHostId,
  capability: string,
  statuses: RuntimeStatuses
): boolean {
  return (
    parseRoutableExecutionHostId(hostId)?.kind === 'local' ||
    pairedBotHostStatus(hostId, statuses)?.capabilities?.includes(capability) === true
  )
}

/** How a bot's host rules pins on its page: null leaves them to clients (an older host), 'home' keeps
 *  Home pinned first and takes side-chat pins, 'home-only' keeps Home pinned and refuses side-chat pins. */
export type BotPinRule = null | 'home' | 'home-only'

export function pinRuleOfCapabilities(
  capabilities: readonly string[] | undefined,
  options?: { sessionTabsOnly?: boolean }
): BotPinRule {
  if (!capabilities?.includes(BOTS_HOME_PIN_RUNTIME_CAPABILITY)) {
    return null
  }
  const sideChatCapability = options?.sessionTabsOnly
    ? BOTS_HOME_PIN_SESSION_TABS_SIDE_CHATS_RUNTIME_CAPABILITY
    : BOTS_HOME_PIN_SIDE_CHATS_RUNTIME_CAPABILITY
  return capabilities.includes(sideChatCapability) ? 'home' : 'home-only'
}

/** Whether `bot`'s host accepts side-chat pins over `session.tabs.setTabProps` (used by web clients). */
export function botHostPinsSideChatsOverSessionTabs(
  bot: { hostId: ExecutionHostId } | null,
  statuses: RuntimeStatuses
): boolean {
  if (bot === null) {
    return false
  }
  return botHostHasCapability(
    bot.hostId,
    BOTS_HOME_PIN_SESSION_TABS_SIDE_CHATS_RUNTIME_CAPABILITY,
    statuses
  )
}

/** `bot`'s host's pin rule; this app's own runtime is this build. */
export function botPinRule(
  bot: { hostId: ExecutionHostId } | null,
  statuses: RuntimeStatuses
): BotPinRule {
  if (bot === null) {
    return null
  }
  return parseRoutableExecutionHostId(bot.hostId)?.kind === 'local'
    ? 'home'
    : pinRuleOfCapabilities(pairedBotHostStatus(bot.hostId, statuses)?.capabilities, {
        sessionTabsOnly: isWebClientLocation()
      })
}

/** Whether `bot`'s host keeps its Home pinned first; an older paired server leaves its pages as they
 *  were. */
export function botHomeRuleApplies(
  bot: { hostId: ExecutionHostId } | null,
  statuses: RuntimeStatuses
): boolean {
  return botPinRule(bot, statuses) !== null
}
