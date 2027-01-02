import { useCallback, useMemo, useSyncExternalStore } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getHostSettingOverride } from '#shared/execution-host/host-setting-overrides'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import {
  readBotHostIds,
  readBotHostListed,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { getTranslatedExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import type { AppState } from '@/store/types'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { NativeChatBotMentionTarget } from '../../native-chat/native-chat-room-context'
import { BotAvatar } from '../avatars/BotAvatar'
import { useBotHostLabels } from '../hosts/use-bot-host-label'
import {
  collidingBotMentionNames,
  deriveBotMentionHostBadge,
  resolvePairedServerMentionHost,
  selectRemoteMentionBots,
  shouldShowBotMentionChipHost
} from '#shared/bots/chats/bot-mention-targets'
import {
  usePairedServerClientHosts,
  usePairedServerOutboundHosts
} from '../hosts/use-paired-server-client-mentions'

const listedHosts = (): string => readBotHostIds().filter(readBotHostListed).join('\n')
const NO_HOST_IDS: readonly ExecutionHostId[] = []

type BotMentionHostLabels = {
  hostLabels: ReadonlyMap<ExecutionHostId, string>
  localLabel: string
}

const selectLocalDisplayLabelOverride = (settings: AppState['settings']): string =>
  getHostSettingOverride(settings, LOCAL_EXECUTION_HOST_ID, 'displayLabel') ?? ''

/** Each bot a draft names, looked up by id among the bots on the computer the chat's agent runs
 *  on, or on the paired server or paired computer its token names: its current name, picture and
 *  whether it is paused; null for one that computer's list no longer has; undefined until that
 *  list is read. */
export function useBotMentionTargets(
  hostId: ExecutionHostId | null,
  sharedHostLabels?: BotMentionHostLabels
): (id: string, server?: string, client?: string) => NativeChatBotMentionTarget | null | undefined {
  const t = useTranslate()
  const enabled = useBotsEnabled() && hostId !== null
  const bots = useBots(enabled, 'roster')
  // The hosts that have answered their bot list, so a bot missing from one is gone.
  const listed = useSyncExternalStore(subscribeToBotChanges, listedHosts, listedHosts)
  const clientHosts = usePairedServerClientHosts(hostId)
  const outboundHosts = usePairedServerOutboundHosts(hostId)
  const reachableBots = useMemo(() => {
    if (!enabled || hostId === null) {
      return []
    }
    const here = bots.filter((bot) => bot.hostId === hostId)
    const remote = selectRemoteMentionBots({
      bots,
      activeHost: hostId,
      localHostId: LOCAL_EXECUTION_HOST_ID,
      clientHosts,
      outboundServers: outboundHosts
    })
    return remote.length > 0 ? [...here, ...remote] : here
  }, [bots, enabled, hostId, clientHosts, outboundHosts])
  const collidingNames = useMemo(
    () =>
      collidingBotMentionNames(
        reachableBots.map((bot) => ({ name: bot.name, hostKey: bot.hostId }))
      ),
    [reachableBots]
  )
  const hasSharedHostLabels = sharedHostLabels !== undefined
  const fallbackHostIds = useMemo(
    () =>
      hasSharedHostLabels || collidingNames.size === 0
        ? NO_HOST_IDS
        : reachableBots.flatMap((bot) =>
            bot.hostId !== hostId && shouldShowBotMentionChipHost(bot.name, true, collidingNames)
              ? [bot.hostId]
              : []
          ),
    [hasSharedHostLabels, collidingNames, reachableBots, hostId]
  )
  const ownHostLabels = useBotHostLabels(fallbackHostIds)
  const needsLocalLabel = !hasSharedHostLabels && fallbackHostIds.includes(LOCAL_EXECUTION_HOST_ID)
  const localLabelOverride = useAppStoreKeyWhen(
    needsLocalLabel,
    'settings',
    selectLocalDisplayLabelOverride,
    ''
  )
  const hostLabels = sharedHostLabels?.hostLabels ?? ownHostLabels
  const localLabel =
    sharedHostLabels?.localLabel ??
    (needsLocalLabel
      ? localLabelOverride || getTranslatedExecutionHostLabel(LOCAL_EXECUTION_HOST_ID, t)
      : '')
  return useCallback(
    (id: string, server?: string, client?: string) => {
      const host = resolvePairedServerMentionHost({
        activeHost: hostId,
        localHostId: LOCAL_EXECUTION_HOST_ID,
        clientHosts,
        outboundServers: outboundHosts,
        mention: { server, client }
      })
      if (!enabled || host === null) {
        return undefined
      }
      const bot = bots.find((entry) => entry.id === id && entry.hostId === host)
      if (!bot) {
        return listed.split('\n').includes(host) ? null : undefined
      }
      const isRemoteHost = host !== hostId
      const hostBadge = shouldShowBotMentionChipHost(bot.name, isRemoteHost, collidingNames)
        ? deriveBotMentionHostBadge({
            isRemoteHost,
            hostLabel: host === LOCAL_EXECUTION_HOST_ID ? localLabel : hostLabels.get(host)
          })
        : null
      return {
        name: bot.name,
        paused: bot.paused,
        avatar: <BotAvatar bot={bot} className="size-full rounded-sm text-3xs" />,
        ...(hostBadge ? { hostLabel: hostBadge.label } : {})
      }
    },
    [
      bots,
      enabled,
      hostId,
      listed,
      clientHosts,
      outboundHosts,
      collidingNames,
      hostLabels,
      localLabel
    ]
  )
}
