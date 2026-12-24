// Resolves which execution host a saved-automation card targets: the chat's own host for local
// saves, or the paired server recorded on `saved.host` for cross-host `--environment <remote>` saves.
import { useMemo } from 'react'
import { useBotForChat } from '@/components/bots/bot-workspace'
import { webhookUnknownBotName } from '@/components/bots/webhooks/webhook-copy'
import { useBots } from '@/lib/bot-catalog'
import { botHostTarget, ownBotHost } from '@/lib/bot-hosts'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useRuntimeStatusesSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectLineageStoreInstallationId } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import type { AgentJournalAutomationSavedHost } from '../../../../../shared/agent-journal-orca-card-items'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { NativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'

type AutomationSaved = NonNullable<NativeChatMessage['automationSaved']>

export type ResolvedAutomationSavedTarget = {
  /** Null when a remote card's paired host is not paired or reachable from this app. */
  target: RuntimeClientTarget | null
  hostId: ExecutionHostId | null
  botName: string
}

export function resolveAutomationSavedHostTarget(args: {
  ownerTarget: RuntimeClientTarget
  host: AgentJournalAutomationSavedHost | undefined
  environments: readonly { id: string; name: string }[]
  statuses: RuntimeStatuses
  ownInstallationId: string | null
}): RuntimeClientTarget | null {
  const { ownerTarget, host, environments, statuses, ownInstallationId } = args
  if (!host) {
    return ownerTarget
  }
  if (host.installationId) {
    if (ownInstallationId && ownInstallationId === host.installationId) {
      return ownBotHost().target
    }
    const byInstallation = environments.find(
      (environment) =>
        lastVerifiedRuntimeStatus(statuses.get(environment.id))?.hostDescriptor?.installationId ===
        host.installationId
    )
    if (byInstallation) {
      return botHostTarget(toRuntimeExecutionHostId(byInstallation.id))
    }
  }
  if (host.environmentId) {
    const byId = environments.find((environment) => environment.id === host.environmentId)
    if (byId) {
      const verifiedInstallationId = lastVerifiedRuntimeStatus(statuses.get(byId.id))
        ?.hostDescriptor?.installationId
      if (
        !host.installationId ||
        !verifiedInstallationId ||
        verifiedInstallationId === host.installationId
      ) {
        return botHostTarget(toRuntimeExecutionHostId(byId.id))
      }
    }
    // Same-host local chat before the environment list hydrates (or in isolated tests).
    if (ownerTarget.kind === 'local' && environments.length === 0) {
      return botHostTarget(toRuntimeExecutionHostId(host.environmentId))
    }
  }
  return null
}

/** Where a saved-automation card reads its webhook/automation state and what bot name errors use. */
export function useAutomationSavedTarget(
  owner: NativeChatVisualOwner | null,
  saved: AutomationSaved
): ResolvedAutomationSavedTarget {
  const chatBot = useBotForChat(owner)
  const bots = useBots()
  const routing = useAppStoreFields(
    ['runtimeEnvironments', 'removedRuntimeEnvironmentIds', 'ownLineageInstallationId'],
    (state) => state
  )
  const resolvedTarget = useRuntimeStatusesSelector((statuses) => {
    if (!owner) {
      return null
    }
    if (!saved.host) {
      return owner.target
    }
    const ownInstallationId =
      selectLineageStoreInstallationId(routing, statuses, LOCAL_EXECUTION_HOST_ID) ?? null
    return resolveAutomationSavedHostTarget({
      ownerTarget: owner.target,
      host: saved.host,
      environments: routing.runtimeEnvironments,
      statuses,
      ownInstallationId
    })
  })
  return useMemo(() => {
    const hostId = resolvedTarget ? getRuntimeTargetHostId(resolvedTarget) : null
    const catalogBotName =
      hostId && saved.automation.bot?.botId
        ? bots.find((bot) => bot.hostId === hostId && bot.id === saved.automation.bot?.botId)?.name
        : undefined
    const botName = saved.host
      ? (catalogBotName ?? saved.host.botName ?? saved.host.label ?? webhookUnknownBotName())
      : (chatBot?.name ?? catalogBotName ?? webhookUnknownBotName())
    return { target: resolvedTarget, hostId, botName }
  }, [resolvedTarget, saved.automation.bot?.botId, saved.host, bots, chatBot?.name])
}
