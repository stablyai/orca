import { useMemo } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { homeRailBotsSource } from '../rail-usage/rail-bot-targets'
import { useFocusedUsageRail } from '../rail-usage/use-shell-usage-rail'
import type { useMobileHomeData } from './use-mobile-home-data'

type HomeUsageRailData = Pick<
  ReturnType<typeof useMobileHomeData>,
  'bots' | 'allClients' | 'hostStates' | 'sortedHosts' | 'accountsByHost'
>

export function useHomeUsageRail({
  bots,
  allClients,
  hostStates,
  sortedHosts,
  accountsByHost
}: HomeUsageRailData): void {
  const t = useMobileTranslation()
  const railBots = useMemo(
    () =>
      homeRailBotsSource({
        bots,
        allClients,
        hostStates,
        fallbackHostName: t('bots.items.thisComputer', 'The computer')
      }),
    [bots, allClients, hostStates, t]
  )
  // Every Home tab leaves the status column free.
  useFocusedUsageRail(
    sortedHosts.map((host) => accountsByHost[host.id]).find(Boolean) ?? null,
    railBots
  )
}
