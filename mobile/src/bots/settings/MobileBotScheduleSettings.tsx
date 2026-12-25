import { MobileBotHomeRotation } from '../MobileBotHomeRotation'
// Settings' Schedule: Memory upkeep for every agent, Look around for one that can run it, and their pages.
import { useState, type ReactNode } from 'react'
import {
  botLookAround,
  lookAroundSupported,
  type BotLookAround
} from '../../../../src/shared/bots/look-around/bot-look-around'
import { BOTS_TIDY_UP_TIME_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { botTidyUp, type BotTidyUp } from '../../../../src/shared/bots/soul-memory/bot-tidy-up'
import { tidyUpSupported } from '../../../../src/shared/bot-types'
import type { BotUpdateParams } from '../../../../src/shared/rpc-contract/bots-params'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { DrillRow } from '../../host-screen/workspace-options/workspace-option-rows'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { PushLevels } from '../../components/bottom-drawer/BottomDrawer'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { lookAroundLine, tidyUpLine } from './bot-settings-lines'
import type { SettingsFeature, SettingsRootPage } from './MobileBotSettingsRoot'
import {
  MobileLookAroundPage,
  MobileLookAroundSection,
  type LookAroundPage
} from '../look-around/MobileBotLookAround'
import {
  MobileTidyUpPage,
  MobileTidyUpSection,
  type TidyUpPage
} from '../soul-memory/MobileBotTidyUp'
import { useMobileBotTidyUp } from '../soul-memory/use-mobile-bot-tidy-up'
import type { RouteBot } from '../panel/use-route-bot'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'

export function useBotScheduleSettings(
  settings: {
    client: RpcClient | null
    routeBot: RouteBot
    showToast: (message: string, durationMs?: number) => void
    /** Look now, for an agent that looks around. */
    upNext: { lookNow: () => void; busy: boolean }
    hostName: string
    online: boolean
  },
  context: {
    banner: ReactNode
    /** A save is in flight, or the host is offline. */
    locked: boolean
    page: SettingsRootPage | null
    setPage: (page: SettingsRootPage | null) => void
    /** Where a page's header Back goes, and its name. */
    back: { label: string; onPress: () => void }
    save: (updates: BotUpdateParams['updates']) => Promise<boolean>
  }
): SettingsFeature {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { bot, reads, activity } = settings.routeBot
  const { banner, locked, page, setPage, back: backToSettings, save } = context
  // A page drilled into from Look around or Memory upkeep; its Back returns there.
  const [lookPage, setLookPage] = useState<LookAroundPage | null>(null)
  const [tidyPage, setTidyPage] = useState<TidyUpPage | null>(null)
  const ours = page === 'look-around' || page === 'tidy-up'
  // A drilled-into page claims Back itself.
  useBackClaim(
    ours && !lookPage && !tidyPage
      ? () => {
          setPage(null)
          return true
        }
      : null
  )
  const tidyUp = useMobileBotTidyUp(settings.client, bot.id, reads, settings.showToast)
  const supportsTidyUpTime = useRouteCapability(BOTS_TIDY_UP_TIME_RUNTIME_CAPABILITY)
  const lookAround = lookAroundSupported(bot.agent) ? settings.upNext : null
  if (!tidyUpSupported(bot.agent)) {
    return { rows: [], page: null }
  }
  const saveLookAround = (change: Partial<BotLookAround>) => void save({ lookAround: change })
  const saveTidyUp = (change: Partial<BotTidyUp>) => void save({ tidyUp: change })
  const rows: SettingsFeature['rows'] = [
    ...(lookAround
      ? [
          {
            key: 'look-around',
            group: 'schedule' as const,
            node: (
              <DrillRow
                label={t('bots.lookAround.title', 'Look around')}
                value={lookAroundLine(
                  botLookAround(bot),
                  activity?.upNext?.state.lastLookedAt,
                  t,
                  intlLocale
                )}
                detail
                onPress={() => setPage('look-around')}
              />
            )
          }
        ]
      : []),
    {
      key: 'tidy-up',
      group: 'schedule',
      node: (
        <DrillRow
          label={t('bots.tidyUp.title', 'Memory upkeep')}
          value={tidyUpLine(botTidyUp(bot), tidyUp.view?.last?.at, t, intlLocale)}
          detail
          onPress={() => setPage('tidy-up')}
        />
      )
    }
  ]
  if (!bot.shareViewer) {
    rows.push({
      key: 'home-rotation',
      group: 'schedule',
      node: (
        <DrillRow
          label={t('bots.homeRotation.title', 'Home rotation')}
          value={
            bot.homeRotation?.setting.on
              ? t('bots.homeRotation.on', 'On')
              : t('bots.homeRotation.off', 'Off')
          }
          detail
          onPress={() => setPage('home-rotation')}
        />
      )
    })
  }
  if (page === 'home-rotation') {
    return {
      rows,
      page: (
        <MobileBotHomeRotation
          key={`${settings.routeBot.hostKey}:${bot.id}`}
          routeBot={settings.routeBot}
          client={settings.client}
          disabled={locked}
          hostName={settings.hostName}
          showToast={settings.showToast}
          banner={banner}
          onBack={backToSettings}
        />
      )
    }
  }
  if (page === 'tidy-up') {
    return {
      rows,
      page: (
        <PushLevels level={tidyPage ?? 'tidy-up'} depth={tidyPage ? 1 : 0}>
          {tidyPage ? (
            <MobileTidyUpPage
              page={tidyPage}
              bot={bot}
              view={tidyUp.view}
              busy={tidyUp.busy}
              supportsTime={supportsTidyUpTime}
              disabled={!settings.online}
              banner={banner}
              save={saveTidyUp}
              onUndo={tidyUp.undo}
              onBack={() => setTidyPage(null)}
            />
          ) : (
            <>
              <SheetHeader
                title={t('bots.tidyUp.title', 'Memory upkeep')}
                onBack={backToSettings}
              />
              {banner}
              <MobileTidyUpSection
                bot={bot}
                view={tidyUp.view}
                disabled={locked || tidyUp.busy}
                save={saveTidyUp}
                onOpen={setTidyPage}
                onTidyNow={tidyUp.tidyNow}
              />
            </>
          )}
        </PushLevels>
      )
    }
  }
  if (page === 'look-around' && lookAround) {
    return {
      rows,
      page: (
        <PushLevels level={lookPage ?? 'look-around'} depth={lookPage ? 1 : 0}>
          {lookPage ? (
            <MobileLookAroundPage
              page={lookPage}
              bot={bot}
              save={saveLookAround}
              onBack={() => setLookPage(null)}
              disabled={!settings.online}
              banner={banner}
            />
          ) : (
            <>
              <SheetHeader
                title={t('bots.lookAround.title', 'Look around')}
                onBack={backToSettings}
              />
              {banner}
              <MobileLookAroundSection
                bot={bot}
                upNext={activity?.upNext}
                disabled={locked || lookAround.busy}
                save={saveLookAround}
                onOpen={setLookPage}
                onLookNow={lookAround.lookNow}
              />
            </>
          )}
        </PushLevels>
      )
    }
  }
  return { rows, page: null }
}
