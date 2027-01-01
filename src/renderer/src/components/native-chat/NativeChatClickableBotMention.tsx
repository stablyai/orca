// Interactive inline bot mention chip/link with quick-peek lightbox, modifier-jump, and ambiguity menu.
import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode
} from 'react'
import { Bot as BotIcon } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openBotHomeTab, subscribeToBotChanges, useBotsEnabled } from '@/lib/bot-catalog'
import { readBotRoster } from '@/lib/bot-catalog-snapshot'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { botRefKey } from '@/lib/bot-hosts'
import { useBotForChat } from '@/lib/bots/workspaces/bot-workspace'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { openBotSession } from '@/components/bots/chats/bot-session-open'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { useBotHostLabels } from '@/components/bots/hosts/use-bot-host-label'
import { usePairedServerClientHosts } from '@/components/bots/hosts/use-paired-server-client-mentions'
import {
  openBotMentionPeek,
  type BotMentionPeekRequest
} from '@/components/bots/peek/bot-mention-peek-modal'
import type { Bot } from '#shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  isEligiblePlainBotName,
  resolveClickableBotMention,
  type ClickableBotMentionInput
} from '#shared/bots/turns/bot-plain-name-mentions'

type NativeChatClickableBotsOverride = {
  bots: readonly Bot[]
  activeHostId: ExecutionHostId | null
  selfBotKey?: string | null
  hostLabels?: ReadonlyMap<ExecutionHostId, string>
  clientHosts?: ReadonlyMap<ExecutionHostId, string>
  onPeek?: (request: BotMentionPeekRequest, trigger: HTMLElement | null) => void
  onJump?: (bot: Bot, chatId?: string) => void
}

/** Optional override for synthetic component fixtures or scoped preview hosts. */
export const NativeChatClickableBotsContext = createContext<NativeChatClickableBotsOverride | null>(
  null
)

export type NativeChatPeekScope = {
  hostId: ExecutionHostId
  selfBotKey: string
}

/** Active peek host and self-bot scope so nested mentions resolve on the peeked bot's host. */
export const NativeChatPeekScopeContext = createContext<NativeChatPeekScope | null>(null)

const NO_BOTS: readonly Bot[] = []
const readNoBots = (): readonly Bot[] => NO_BOTS

/** Passive roster read: follows already-loaded bots without triggering background RPCs from markdown rows. */
function usePassiveBotRoster(enabled: boolean): readonly Bot[] {
  return useSyncExternalStore(
    enabled ? subscribeToBotChanges : subscribeToNothing,
    enabled ? readBotRoster : readNoBots,
    enabled ? readBotRoster : readNoBots
  )
}

function useClickableBotScope(): {
  bots: readonly Bot[]
  activeHostId: ExecutionHostId | null
  selfBotKey: string | null
  clientHosts: ReadonlyMap<ExecutionHostId, string>
  hostLabelsOverride: ReadonlyMap<ExecutionHostId, string> | undefined
  onPeek: (request: BotMentionPeekRequest, trigger: HTMLElement | null) => void
  onJump: (bot: Bot, chatId?: string) => void
} {
  const override = useContext(NativeChatClickableBotsContext)
  const peekScope = useContext(NativeChatPeekScopeContext)
  const enabled = useBotsEnabled() && override === null
  const catalogBots = usePassiveBotRoster(enabled)
  const visualOwner = useNativeChatVisualOwner()
  const selfBot = useBotForChat(override ? null : visualOwner, null)
  const activeHostId: ExecutionHostId | null =
    peekScope?.hostId ??
    (override
      ? override.activeHostId
      : visualOwner
        ? getRuntimeTargetHostId(visualOwner.target)
        : LOCAL_EXECUTION_HOST_ID)
  const liveClientHosts = usePairedServerClientHosts(override ? null : activeHostId)
  const clientHosts = override?.clientHosts ?? liveClientHosts
  const bots = override ? override.bots : enabled ? catalogBots : NO_BOTS
  const selfBotKey =
    peekScope?.selfBotKey ??
    (override ? (override.selfBotKey ?? null) : selfBot ? botRefKey(selfBot) : null)
  const onPeek =
    override?.onPeek ??
    ((request: BotMentionPeekRequest, trigger: HTMLElement | null) =>
      openBotMentionPeek(request, { returnFocusTo: trigger }))
  const onJump =
    override?.onJump ??
    ((bot: Bot, chatId?: string) => {
      if (chatId) {
        openBotSession(bot, chatId)
      } else {
        void openBotHomeTab(bot)
      }
    })
  return {
    bots,
    activeHostId,
    selfBotKey,
    clientHosts,
    hostLabelsOverride: override?.hostLabels,
    onPeek,
    onJump
  }
}

/** Memoized eligible plain-text bot names for markdown linkification; stable across status polls. */
export function useNativeChatPlainBotNames(enabled: boolean): readonly string[] | null {
  const override = useContext(NativeChatClickableBotsContext)
  const peekScope = useContext(NativeChatPeekScopeContext)
  const botsEnabled = useBotsEnabled()
  const readCatalog = enabled && override === null && botsEnabled
  const catalogBots = usePassiveBotRoster(readCatalog)
  const visualOwner = useNativeChatVisualOwner()
  const selfBot = useBotForChat(readCatalog ? visualOwner : null, null)
  const bots = !enabled ? NO_BOTS : override ? override.bots : readCatalog ? catalogBots : NO_BOTS
  const selfBotKey =
    peekScope?.selfBotKey ??
    (override ? (override.selfBotKey ?? null) : selfBot ? botRefKey(selfBot) : null)

  const key = bots
    .filter((bot) => isEligiblePlainBotName(bot.name) && botRefKey(bot) !== selfBotKey)
    .map((bot) => bot.name)
    .join('\n')
  return useMemo(() => (key ? key.split('\n') : null), [key])
}

function isDirectJumpGesture(event: MouseEvent): boolean {
  return navigator.userAgent.includes('Mac') ? event.metaKey : event.ctrlKey
}

const PLAIN_MENTION_BUTTON_CLASS =
  'inline cursor-pointer rounded-sm bg-chat-foreground/[0.07] px-1 py-px align-baseline font-medium text-chat-foreground-strong transition-colors hover:bg-chat-foreground/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [box-decoration-break:clone] [-webkit-box-decoration-break:clone]'

const CHIP_MENTION_BUTTON_CLASS =
  'inline cursor-pointer rounded-sm bg-accent px-0.5 align-baseline font-medium text-foreground transition-colors hover:bg-chat-foreground/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [box-decoration-break:clone] [-webkit-box-decoration-break:clone]'

function AmbiguousBotMentionMenu({
  bots,
  mentionLabel,
  plain,
  hostLabelsOverride,
  onPick,
  children
}: {
  bots: readonly Bot[]
  mentionLabel: string
  plain: boolean
  hostLabelsOverride?: ReadonlyMap<ExecutionHostId, string>
  onPick: (bot: Bot, trigger: HTMLElement | null) => void
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const hostIds = useMemo(
    () => (hostLabelsOverride ? [] : bots.map((bot) => bot.hostId)),
    [bots, hostLabelsOverride]
  )
  const catalogHostLabels = useBotHostLabels(hostIds)
  const hostLabels = hostLabelsOverride ?? catalogHostLabels
  const localHostLabel = t('bots.mentionPeek.thisComputer', 'This computer')

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          data-orca-mention={plain ? 'bot-plain' : 'bot'}
          data-orca-bot-mention-interactive="true"
          data-orca-bot-mention-ambiguous="true"
          aria-label={t('bots.mentionPeek.chooseBotAria', 'Choose {{name}} to peek', {
            name: mentionLabel
          })}
          className={plain ? PLAIN_MENTION_BUTTON_CLASS : CHIP_MENTION_BUTTON_CLASS}
        >
          {plain ? (
            <BotIcon
              className="mr-0.5 inline size-3 align-[-0.12em] text-chat-foreground-faint"
              aria-hidden
            />
          ) : null}
          {children}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={6} className="w-72">
        <DropdownMenuLabel variant="title">
          {t('bots.mentionPeek.disambiguateHeading', 'Multiple bots match "{{name}}"', {
            name: mentionLabel
          })}
        </DropdownMenuLabel>
        {bots.map((candidate) => {
          const place =
            candidate.hostId === LOCAL_EXECUTION_HOST_ID
              ? localHostLabel
              : (hostLabels.get(candidate.hostId) ?? candidate.hostId)
          return (
            <DropdownMenuItem
              key={botRefKey(candidate)}
              onSelect={() => onPick(candidate, triggerRef.current)}
            >
              <BotAvatar bot={candidate} className="size-5 shrink-0" />
              <span className="min-w-0 flex-1 truncate font-medium">{candidate.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {candidate.paused
                  ? t('bots.mentionPeek.hostPaused', '{{host}} · Paused', { host: place })
                  : place}
              </span>
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function NativeChatClickableBotMention({
  botId,
  server,
  client,
  chatId,
  mentionName,
  plain = false,
  fallbackClassName,
  children
}: {
  botId?: string
  server?: string
  client?: string
  chatId?: string
  mentionName?: string
  plain?: boolean
  fallbackClassName?: string
  children?: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const { bots, activeHostId, selfBotKey, clientHosts, hostLabelsOverride, onPeek, onJump } =
    useClickableBotScope()

  const input = useMemo<ClickableBotMentionInput | null>(() => {
    if (botId) {
      return { kind: 'bound', botId, server, client, chatId }
    }
    if (mentionName) {
      return { kind: plain ? 'plain' : 'at', name: mentionName }
    }
    return null
  }, [botId, server, client, chatId, mentionName, plain])

  const resolution = useMemo(
    () =>
      input
        ? resolveClickableBotMention(input, bots, { activeHostId, selfBotKey, clientHosts })
        : { kind: 'unresolved' as const },
    [input, bots, activeHostId, selfBotKey, clientHosts]
  )

  if (resolution.kind === 'unresolved') {
    if (plain) {
      return <>{children}</>
    }
    return (
      <span data-orca-mention="bot" className={fallbackClassName}>
        {children}
      </span>
    )
  }

  if (resolution.kind === 'ambiguous') {
    return (
      <AmbiguousBotMentionMenu
        bots={resolution.bots}
        mentionLabel={mentionName ?? resolution.bots[0]?.name ?? ''}
        plain={plain}
        hostLabelsOverride={hostLabelsOverride}
        onPick={(bot, trigger) => onPeek({ botId: bot.id, hostId: bot.hostId }, trigger)}
      >
        {children}
      </AmbiguousBotMentionMenu>
    )
  }

  const { bot, chatId: resolvedChatId } = resolution
  return (
    <button
      type="button"
      data-orca-mention={plain ? 'bot-plain' : 'bot'}
      data-orca-bot-mention-interactive="true"
      aria-haspopup="dialog"
      aria-label={t('bots.mentionPeek.peekBotAria', 'Peek {{name}} chat', { name: bot.name })}
      className={cn(plain ? PLAIN_MENTION_BUTTON_CLASS : CHIP_MENTION_BUTTON_CLASS)}
      onClick={(event) => {
        event.stopPropagation()
        if (isDirectJumpGesture(event)) {
          onJump(bot, resolvedChatId)
          return
        }
        onPeek(
          {
            botId: bot.id,
            hostId: bot.hostId,
            ...(resolvedChatId ? { chatId: resolvedChatId } : {})
          },
          event.currentTarget
        )
      }}
    >
      {plain ? (
        <BotIcon
          className="mr-0.5 inline size-3 align-[-0.12em] text-chat-foreground-faint"
          aria-hidden
        />
      ) : null}
      {children}
    </button>
  )
}
