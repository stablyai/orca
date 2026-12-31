// Presentational quick-peek chat lightbox surface shared by the live dialog and component fixtures.
import { useMemo, type ReactNode } from 'react'
import {
  AlertCircle,
  AppWindow,
  ArrowLeft,
  ArrowUpRight,
  Loader2,
  MessageSquare,
  SquareArrowOutUpRight,
  X
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { botRefKey } from '@/lib/bot-hosts'
import {
  normalizeSyntaxColorScheme,
  SyntaxColorSchemeContext
} from '@/lib/syntax-highlighting/syntax-color-scheme'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  useNativeChatAppearanceStyle
} from '@/components/native-chat/appearance/native-chat-appearance-style'
import { NativeChatMessageList } from '@/components/native-chat/NativeChatMessageList'
import { NativeChatInSubagentSheet } from '@/components/native-chat/subagents/native-chat-subagent-sheet-context'
import { NativeChatToolRunWindowProvider } from '@/components/native-chat/tools/runs/native-chat-tool-run-window-context'
import { NativeChatSlackPeopleContext } from '@/components/native-chat/native-chat-markdown-mentions'
import {
  NativeChatPeekScopeContext,
  type NativeChatPeekScope
} from '@/components/native-chat/NativeChatClickableBotMention'
import type { NativeChatLiveSession } from '@/components/native-chat/session/terminal/read/native-chat-live-session-contract'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '#shared/agent-session/agent-session-wire'
import { slackPeopleOf } from '#shared/connectors/slack-mention-tokens'
import { botChatIdLabel } from '#shared/bots/turns/bot-mention-context'
import type { Bot } from '#shared/bot-types'

const NO_FIND = { isOpen: false, query: '' } as const

export type BotMentionPeekWindowAction = {
  kind: 'new-window' | 'show-window'
  disabled?: boolean
  onTrigger: () => void
}

type BotMentionPeekContentProps = {
  bot: Bot | null
  hostLabel?: string | null
  chatId?: string
  session: NativeChatLiveSession | null
  journalItems?: readonly AgentJournalRenderItem[]
  journalSubmissions?: readonly AgentJournalSubmission[]
  journalLatestTurn?: AgentSessionLatestTurn | null
  isWorking?: boolean
  needsDecision?: boolean
  errorMessage?: string | null
  canGoBack?: boolean
  onGoBack?: () => void
  onJumpToBot?: () => void
  windowAction?: BotMentionPeekWindowAction | null
}

type BotMentionPeekDialogFrameProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus?: (event: Event) => void
  contentClassName?: string
  children: ReactNode
}

/** Stable modal frame kept mounted across chained peeks so focus and Back stack stay intact. */
export function BotMentionPeekDialogFrame({
  open,
  onOpenChange,
  onCloseAutoFocus,
  contentClassName,
  children
}: BotMentionPeekDialogFrameProps): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        surface="panel"
        onCloseAutoFocus={onCloseAutoFocus}
        className={cn(
          'flex h-[min(78dvh,720px)] w-[min(92vw,840px)] max-w-[calc(100%-2rem)] flex-col overflow-hidden sm:max-w-[840px]',
          contentClassName
        )}
      >
        {children}
      </DialogContent>
    </Dialog>
  )
}

function BotMentionPeekHeader({
  bot,
  hostLabel,
  chatId,
  isWorking,
  needsDecision,
  canGoBack,
  onGoBack,
  onJumpToBot,
  windowAction
}: Pick<
  BotMentionPeekContentProps,
  | 'bot'
  | 'hostLabel'
  | 'chatId'
  | 'isWorking'
  | 'needsDecision'
  | 'canGoBack'
  | 'onGoBack'
  | 'onJumpToBot'
  | 'windowAction'
>): React.JSX.Element {
  const t = useTranslate()
  const scopeLabel = chatId ? botChatIdLabel(chatId) : t('bots.mentionPeek.homeChat', 'Home Chat')
  const subtitleParts = [scopeLabel, hostLabel].filter(Boolean)

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border bg-popover px-4 py-2.5">
      <div className="flex min-w-44 flex-1 items-center gap-2.5">
        {canGoBack && onGoBack ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={onGoBack}
                aria-label={t('bots.mentionPeek.back', 'Back to previous bot')}
              >
                <ArrowLeft className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {t('bots.mentionPeek.back', 'Back to previous bot')}
            </TooltipContent>
          </Tooltip>
        ) : null}
        {bot ? <BotAvatar bot={bot} className="size-6 shrink-0" /> : null}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <DialogTitle size="compact" className="min-w-0">
              <span className="block truncate">
                {bot?.name ?? t('bots.mentionPeek.unavailableTitle', 'Bot unavailable')}
              </span>
            </DialogTitle>
            {bot?.paused ? (
              <Badge variant="compactMuted" className="shrink-0">
                {t('bots.chat.mentionPaused', 'Paused')}
              </Badge>
            ) : null}
            {needsDecision ? (
              <Badge variant="compactWarning" className="shrink-0">
                {t('bots.mentionPeek.needsYou', 'Needs you')}
              </Badge>
            ) : isWorking ? (
              <Badge variant="compactMuted" className="shrink-0">
                {t('bots.mentionPeek.working', 'Working')}
              </Badge>
            ) : null}
          </div>
          <DialogDescription size="compact" className="min-w-0">
            <span className="block truncate">
              {bot
                ? subtitleParts.join(' · ')
                : t(
                    'bots.mentionPeek.unavailableSubtitle',
                    'This bot is no longer listed on its host.'
                  )}
            </span>
          </DialogDescription>
        </div>
      </div>

      <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        {bot && onJumpToBot ? (
          <Button type="button" variant="outline" size="xs" onClick={onJumpToBot}>
            <ArrowUpRight className="size-3.5" />
            {t('bots.mentionPeek.jumpToBot', 'Jump to Bot')}
          </Button>
        ) : null}
        {bot && windowAction ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={windowAction.disabled}
            onClick={windowAction.onTrigger}
          >
            {windowAction.kind === 'show-window' ? (
              <AppWindow className="size-3.5" />
            ) : (
              <SquareArrowOutUpRight className="size-3.5" />
            )}
            {windowAction.kind === 'show-window'
              ? t('sidebar.windowMenu.showWindow', 'Show Window')
              : t('sidebar.windowMenu.openInNewWindow', 'Open in New Window')}
          </Button>
        ) : null}
        <DialogClose asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('auto.components.ui.dialog.f26c4baeda', 'Close')}
          >
            <X className="size-4" />
          </Button>
        </DialogClose>
      </div>
    </div>
  )
}

function BotMentionPeekBody({
  bot,
  session,
  journalItems,
  journalSubmissions,
  journalLatestTurn,
  isWorking,
  errorMessage,
  onJumpToBot,
  syntaxColorScheme
}: Pick<
  BotMentionPeekContentProps,
  | 'bot'
  | 'session'
  | 'journalItems'
  | 'journalSubmissions'
  | 'journalLatestTurn'
  | 'isWorking'
  | 'errorMessage'
  | 'onJumpToBot'
> & {
  syntaxColorScheme: ReturnType<typeof normalizeSyntaxColorScheme>
}): React.JSX.Element {
  const t = useTranslate()
  const slackPeople = useMemo(() => (session ? slackPeopleOf(session.messages) : null), [session])
  const peekScope = useMemo<NativeChatPeekScope | null>(
    () => (bot ? { hostId: bot.hostId, selfBotKey: botRefKey(bot) } : null),
    [bot]
  )

  if (!bot) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <AlertCircle className="size-5 text-muted-foreground" aria-hidden />
        <p className="text-sm text-chat-foreground">
          {t('bots.mentionPeek.notFound', 'This bot could not be found.')}
        </p>
      </div>
    )
  }
  if (errorMessage) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <AlertCircle className="size-5 text-muted-foreground" aria-hidden />
        <div className="space-y-1">
          <p className="text-sm font-medium text-chat-foreground-strong">
            {t('bots.mentionPeek.loadFailed', 'Could not load chat preview')}
          </p>
          <p className="max-w-md text-xs text-chat-foreground-faint">{errorMessage}</p>
        </div>
        {onJumpToBot ? (
          <Button type="button" variant="outline" size="sm" onClick={onJumpToBot}>
            <ArrowUpRight className="size-3.5" />
            {t('bots.mentionPeek.jumpToBot', 'Jump to Bot')}
          </Button>
        ) : null}
      </div>
    )
  }
  if (!session) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <MessageSquare className="size-5 text-muted-foreground" aria-hidden />
        <div className="space-y-1">
          <p className="text-sm font-medium text-chat-foreground-strong">
            {t('bots.mentionPeek.noSessionTitle', 'No messages in Home Chat yet')}
          </p>
          <p className="max-w-md text-xs text-chat-foreground-faint">
            {t('bots.mentionPeek.noSessionBody', 'Jump to {{name}} to start a conversation.', {
              name: bot.name
            })}
          </p>
        </div>
        {onJumpToBot ? (
          <Button type="button" variant="outline" size="sm" onClick={onJumpToBot}>
            <ArrowUpRight className="size-3.5" />
            {t('bots.mentionPeek.jumpToBot', 'Jump to Bot')}
          </Button>
        ) : null}
      </div>
    )
  }
  if (session.status === 'loading') {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-chat-foreground-faint">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        <span>{t('bots.mentionPeek.loading', 'Loading chat…')}</span>
      </div>
    )
  }
  if (session.messages.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <MessageSquare className="size-5 text-muted-foreground" aria-hidden />
        <p className="text-sm text-chat-foreground-faint">
          {t('bots.mentionPeek.emptyChat', 'No messages yet.')}
        </p>
      </div>
    )
  }
  return (
    <SyntaxColorSchemeContext.Provider value={syntaxColorScheme}>
      <NativeChatPeekScopeContext.Provider value={peekScope}>
        <NativeChatInSubagentSheet value>
          <NativeChatToolRunWindowProvider isVisible find={NO_FIND}>
            <NativeChatSlackPeopleContext.Provider value={slackPeople}>
              <NativeChatMessageList
                session={session}
                journalItems={journalItems}
                journalSubmissions={journalSubmissions}
                journalLatestTurn={journalLatestTurn}
                isVisible
                isWorking={Boolean(isWorking)}
                expandSignal={false}
              />
            </NativeChatSlackPeopleContext.Provider>
          </NativeChatToolRunWindowProvider>
        </NativeChatInSubagentSheet>
      </NativeChatPeekScopeContext.Provider>
    </SyntaxColorSchemeContext.Provider>
  )
}

/** Header, transcript body, and footer rendered inside a stable BotMentionPeekDialogFrame. */
export function BotMentionPeekContent({
  bot,
  hostLabel,
  chatId,
  session,
  journalItems,
  journalSubmissions,
  journalLatestTurn,
  isWorking = false,
  needsDecision = false,
  errorMessage,
  canGoBack = false,
  onGoBack,
  onJumpToBot,
  windowAction
}: BotMentionPeekContentProps): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const appearance = useNativeChatAppearanceStyle(settings)
  const syntaxColorScheme = normalizeSyntaxColorScheme(appearance.colorScheme)

  return (
    <>
      <BotMentionPeekHeader
        bot={bot}
        hostLabel={hostLabel}
        chatId={chatId}
        isWorking={isWorking}
        needsDecision={needsDecision}
        canGoBack={canGoBack}
        onGoBack={onGoBack}
        onJumpToBot={onJumpToBot}
        windowAction={windowAction}
      />

      <div
        className={cn(
          NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
          appearance.colorScheme === 'dark'
            ? 'nc-d'
            : appearance.colorScheme === 'light'
              ? 'nc-l'
              : undefined,
          'relative flex min-h-0 flex-1 flex-col overflow-hidden [container-type:size]'
        )}
        style={appearance}
        data-native-chat-scheme={appearance.colorScheme}
      >
        <BotMentionPeekBody
          bot={bot}
          session={session}
          journalItems={journalItems}
          journalSubmissions={journalSubmissions}
          journalLatestTurn={journalLatestTurn}
          isWorking={isWorking}
          errorMessage={errorMessage}
          onJumpToBot={onJumpToBot}
          syntaxColorScheme={syntaxColorScheme}
        />
      </div>

      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-popover px-4 py-2 text-xs text-muted-foreground">
        {needsDecision && bot ? (
          <>
            <span className="min-w-0 truncate text-foreground">
              {t('bots.mentionPeek.needsDecisionBanner', '{{name}} is waiting for your decision.', {
                name: bot.name
              })}
            </span>
            {onJumpToBot ? (
              <Button type="button" variant="default" size="xs" onClick={onJumpToBot}>
                {t('bots.mentionPeek.openToRespond', 'Open to respond')}
              </Button>
            ) : null}
          </>
        ) : (
          <span className="min-w-0 truncate">
            {t(
              'bots.mentionPeek.footerHint',
              'Quick peek — close to return to your chat without losing your place.'
            )}
          </span>
        )}
      </div>
    </>
  )
}

/** Complete presentational lightbox dialog used by component fixtures. */
export function BotMentionPeekSurface({
  open,
  onOpenChange,
  onCloseAutoFocus,
  contentClassName,
  ...contentProps
}: BotMentionPeekContentProps & {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCloseAutoFocus?: (event: Event) => void
  contentClassName?: string
}): React.JSX.Element {
  return (
    <BotMentionPeekDialogFrame
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      contentClassName={contentClassName}
    >
      <BotMentionPeekContent {...contentProps} />
    </BotMentionPeekDialogFrame>
  )
}
