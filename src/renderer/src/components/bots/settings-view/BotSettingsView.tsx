// A bot's settings: one view with a root and drill-in subpages, shown by two hosts, the bot's right panel
// (its header gear) and Settings › Bots. Hosts differ only in width, scrolling and where Back goes from the root.
import { SettingsSubpageHeading } from '@/components/settings/navigation/SettingsBackButton'
import { useResetOtherBotConnectorPage } from '../bot-connector-page'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef } from 'react'
import { ChevronLeft, CloudOff } from 'lucide-react'
import { BreadcrumbButton } from '@/components/ui/breadcrumb-button'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { useBotHome } from '../../settings/bots/use-bot-home-file'
import { updateBotReporting } from '../bot-update-reporting'
import {
  type BotItemOpenRequest,
  declineBotItemOpenRequest,
  usePendingBotItemOpenRequest
} from '../items/bot-item-open'
import { useBotComputerName } from './BotComputerPage'
import {
  createBotSettingsLeaveGuards,
  BotSettingsLeaveGuardContext
} from './bot-settings-leave-guard'
import {
  type BotSettingsHost,
  type BotSettingsPage,
  botSettingsPageTitle,
  setBotSettingsPlace,
  useBotSettingsPlace
} from './bot-settings-place'
import { BotSettingsRoot } from './BotSettingsRoot'
import { SettingsControlsOffContext } from './BotSettingsRows'
import { BotSettingsSubpage } from './BotSettingsSubpage'
import { useBotPicturePaste } from './use-bot-picture-paste'

/** Where a crumb goes: the settings root, or out of the view as Back from the root does. */
type CrumbTarget = 'root' | 'exit'

function Crumb({
  bot,
  page,
  host,
  go
}: {
  bot: Bot
  page: BotSettingsPage | null
  host: BotSettingsHost
  go: (to: CrumbTarget) => void
}): React.JSX.Element {
  const t = useTranslate()
  const settings = t('bots.panel.settings.title', 'Settings')
  const title = t('bots.settingsView.crumb', 'Bot settings')
  const back = page
    ? t('bots.settingsView.backToSettings', 'Back to Settings')
    : host === 'panel'
      ? t('bots.settingsView.backToItems', 'Back to Home')
      : t('bots.settingsView.backToBots', 'Back to Bots')
  const sep = (
    <span aria-hidden className="shrink-0 text-muted-foreground">
      /
    </span>
  )
  if (host === 'page') {
    return (
      <>
        {page ? (
          <nav aria-label={title} className="mb-2 flex min-w-0 items-center gap-1 text-[13px]">
            <BreadcrumbButton className="shrink-0" onClick={() => go('exit')}>
              {t('settings.bots.title', 'Bots')}
            </BreadcrumbButton>
            {sep}
            <BreadcrumbButton onClick={() => go('root')}>{bot.name}</BreadcrumbButton>
          </nav>
        ) : null}
        <SettingsSubpageHeading
          label={back}
          onBack={() => go(page ? 'root' : 'exit')}
          title={page ? botSettingsPageTitle(page) : title}
        />
      </>
    )
  }
  return (
    <nav
      aria-label={title}
      className="flex h-11 min-w-0 shrink-0 items-center gap-1 border-b border-border pr-2.5 pl-1.5 text-[13px]"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={back}
            onClick={() => go(page ? 'root' : 'exit')}
          >
            <ChevronLeft />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {back}
        </TooltipContent>
      </Tooltip>
      <BreadcrumbButton onClick={() => go('exit')}>{bot.name}</BreadcrumbButton>
      {sep}
      {page ? (
        <>
          <BreadcrumbButton
            className="shrink-0 @max-[300px]/settings-view:hidden"
            onClick={() => go('root')}
          >
            {settings}
          </BreadcrumbButton>
          <span className="contents @max-[300px]/settings-view:hidden">{sep}</span>
          <span aria-current="page" className="max-w-[65%] shrink-0 truncate font-semibold">
            {botSettingsPageTitle(page)}
          </span>
        </>
      ) : (
        <span aria-current="page" className="shrink-0 font-semibold">
          {settings}
        </span>
      )}
    </nav>
  )
}

/** Focus after a screen change: the row Back came from, else the screen itself, unless it is elsewhere. */
function focusScreen(
  node: HTMLElement,
  cameFrom: BotSettingsPage | null,
  preventScroll: boolean
): void {
  const active = document.activeElement
  if (active && active !== document.body && !node.contains(active)) {
    return
  }
  const row = cameFrom
    ? node.querySelector<HTMLElement>(`[data-settings-page="${cameFrom}"]`)
    : null
  // Focusing a tall region with scrolling enabled pushes its heading and Back above the viewport.
  ;(row ?? node.querySelector<HTMLElement>('[data-settings-screen]'))?.focus({
    preventScroll: !row || preventScroll
  })
}

function findScrollContainer(screen: HTMLElement, host: BotSettingsHost): HTMLElement | null {
  if (host === 'panel') {
    return screen
  }
  let parent = screen.parentElement
  while (parent) {
    const overflowY = getComputedStyle(parent).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll') {
      return parent
    }
    parent = parent.parentElement
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null
}

export function BotSettingsView({
  bot,
  host,
  onExit,
  onDeleted
}: {
  bot: Bot
  host: BotSettingsHost
  /** Back from the root: to Activity in the panel, to the Bots list in Settings. */
  onExit: () => void
  onDeleted: () => void
}): React.JSX.Element {
  useResetOtherBotConnectorPage(bot)
  const place = useBotSettingsPlace(host, bot.id)
  const page = place?.page ?? null
  const home = useBotHome(bot)
  const offline = useBotHostOffline(bot.hostId)
  const computer = useBotComputerName(bot)
  const t = useTranslate()
  const onPaste = useBotPicturePaste(bot)
  const update = useCallback(
    (updates: BotUpdateParams['updates']) => updateBotReporting(bot, updates),
    [bot]
  )
  const guards = useMemo(() => createBotSettingsLeaveGuards(), [])
  // The subpage Back left, whose row takes focus on the root, and the root scroll position to restore.
  const cameFrom = useRef<BotSettingsPage | null>(null)
  const screenRef = useRef<HTMLElement | null>(null)
  const rootScrollTop = useRef<number | null>(null)

  const open = (next: BotSettingsPage): void => {
    if (!page && screenRef.current) {
      const scroller = findScrollContainer(screenRef.current, host)
      if (scroller) {
        rootScrollTop.current = scroller.scrollTop
      }
    }
    cameFrom.current = null
    setBotSettingsPlace(host, { botId: bot.id, page: next })
  }
  // Resolves false when the open subpage's guard kept the view where it is.
  const go = useCallback(
    async (to: CrumbTarget): Promise<boolean> => {
      if (page && !(await guards.ask())) {
        return false
      }
      if (to === 'exit') {
        onExit()
        return true
      }
      cameFrom.current = page
      setBotSettingsPlace(host, { botId: bot.id, page: null })
      return true
    },
    [bot.id, guards, host, onExit, page]
  )
  const back = useCallback(() => go(page ? 'root' : 'exit'), [go, page])

  // An item opened for this bot belongs in its Activity tab, which the panel's settings cover, so the
  // panel leaves the way Back does, asking the open subpage first. Staying drops the ask.
  const itemAsk = usePendingBotItemOpenRequest(bot)
  const leaveForItem = useEffectEvent(async (ask: BotItemOpenRequest) => {
    if (!(await go('exit'))) {
      declineBotItemOpenRequest(ask)
    }
  })
  useEffect(() => {
    if (host === 'panel' && itemAsk) {
      void leaveForItem(itemAsk)
    }
  }, [host, itemAsk])

  // When focus is outside the page, navigate back before Settings handles Escape at document level.
  useEffect(() => {
    if (host !== 'page' || !page) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeOwnedKeyboardEvent(event)) {
        return
      }
      if (
        hasVisibleOverlay() ||
        (event.target instanceof Node && screenRef.current?.parentElement?.contains(event.target))
      ) {
        return
      }
      event.preventDefault()
      void back()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [back, host, page])

  const showScreen = useCallback(
    (node: HTMLDivElement | null): void => {
      if (!node) {
        return
      }
      const screen = node.querySelector<HTMLElement>('[data-settings-screen]')
      screenRef.current = screen
      const scroller = screen ? findScrollContainer(screen, host) : null
      let restoredScroll = false
      if (!page && rootScrollTop.current !== null && scroller) {
        scroller.scrollTop = rootScrollTop.current
        rootScrollTop.current = null
        restoredScroll = true
      } else if (page && host === 'page' && scroller) {
        scroller.scrollTop = 0
      }
      focusScreen(node, cameFrom.current, restoredScroll)
    },
    [host, page]
  )

  return (
    <BotSettingsLeaveGuardContext.Provider value={guards}>
      <div
        // A new screen starts at its top, with focus on it.
        key={page ?? 'root'}
        ref={showScreen}
        onPaste={onPaste}
        onKeyDown={(event) => {
          // Inline editors and nested connector pages get first refusal.
          if (
            event.key !== 'Escape' ||
            isImeOwnedKeyboardEvent(event) ||
            event.defaultPrevented ||
            (host === 'page' && (!page || hasVisibleOverlay())) ||
            !(event.target instanceof Node && event.currentTarget.contains(event.target))
          ) {
            return
          }
          event.preventDefault()
          void back()
        }}
        className={cn(
          '@container/settings-view flex min-w-0 flex-col',
          host === 'panel' ? 'min-h-0 flex-1' : 'mx-auto w-full max-w-[720px]'
        )}
      >
        <Crumb bot={bot} page={page} host={host} go={(to) => void go(to)} />
        <div
          data-settings-screen=""
          role="region"
          tabIndex={-1}
          aria-label={
            page ? botSettingsPageTitle(page) : t('bots.panel.settings.title', 'Settings')
          }
          className={cn(
            'flex min-w-0 flex-col gap-[18px] outline-none',
            host === 'panel'
              ? 'scrollbar-sleek min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pt-3.5 pb-6'
              : 'pt-5 pb-6'
          )}
        >
          {offline ? (
            <p
              role="status"
              className="flex items-start gap-2 px-1 text-xs wrap-anywhere text-muted-foreground"
            >
              <CloudOff className="mt-px size-3.5 shrink-0" />
              {t('settings.bots.group.offline', 'Can’t reach {{host}}', { host: computer })}
            </p>
          ) : null}
          {/* Its server is down: the last read shows dimmed. Rows still open their pages; controls are off. */}
          <SettingsControlsOffContext.Provider value={offline}>
            {place?.page ? (
              <fieldset
                disabled={offline}
                className={cn(
                  'flex min-w-0 flex-col gap-[18px]',
                  place.page === 'soul' && host === 'panel' ? 'min-h-0 flex-1' : null,
                  offline ? 'opacity-60' : null
                )}
              >
                <BotSettingsSubpage
                  bot={bot}
                  home={home}
                  place={{ ...place, page: place.page }}
                  update={update}
                />
              </fieldset>
            ) : (
              <div
                data-bot-settings-root={host === 'panel' ? '' : undefined}
                data-bot-settings-page={host === 'page' ? '' : undefined}
                className={cn(
                  'flex min-w-0 flex-col gap-3 data-bot-settings-page:gap-6',
                  offline ? 'opacity-60' : null
                )}
              >
                <BotSettingsRoot
                  host={host}
                  bot={bot}
                  home={home}
                  update={update}
                  open={open}
                  onDeleted={onDeleted}
                />
              </div>
            )}
          </SettingsControlsOffContext.Provider>
        </div>
      </div>
    </BotSettingsLeaveGuardContext.Provider>
  )
}
