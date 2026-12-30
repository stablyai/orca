import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import type {
  PluginChatLinkAction,
  PluginChatLinkCard
} from '#shared/plugins/contributions/plugin-chat-link-contribution'
import { filesystemPathToFileUri } from '#shared/file-links/file-uri-path'
import { useNativeChatVisualOwner } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { useNativeChatLinkClick } from '../actions/native-chat-link-click-context'
import { CARD_OFFSET, WINDOW_MARGIN } from '../previews/link-peek-side'
import {
  requestPluginChatLink,
  usePluginChatLinkKnown,
  usePluginChatLinkRevision
} from './plugin-chat-link-store'
import { usePluginLinkCardOpen } from './use-plugin-link-card-open'

type CardState =
  | { status: 'idle' | 'loading' | 'failed' }
  | { status: 'ready'; card: PluginChatLinkCard | null }

const IDLE: CardState = { status: 'idle' }

function fileHref(path: string, line: number | undefined): string {
  const url = filesystemPathToFileUri(path)
  return line ? `${url}#L${line}` : url
}

/** The chat's workspace: its owner's, else the focused one. */
function useChatWorkspaceId(): string | null {
  const owner = useNativeChatVisualOwner()
  const active = useAppStoreKey('activeWorktreeId', (id) => (owner ? null : id))
  return owner?.worktreeId ?? active ?? null
}

function PluginLinkCardBody({
  state,
  busy,
  onPress
}: {
  state: CardState
  busy: string | null
  onPress: (button: string) => void
}): ReactNode {
  const t = useTranslate()
  if (state.status === 'loading' || state.status === 'idle') {
    return (
      <p className="text-xs text-muted-foreground">
        {t('components.native-chat.pluginLink.loading', 'Loading…')}
      </p>
    )
  }
  if (state.status === 'failed') {
    return (
      <p className="text-xs text-muted-foreground">
        {t('components.native-chat.pluginLink.failed', 'Preview unavailable.')}
      </p>
    )
  }
  const card = state.status === 'ready' ? state.card : null
  if (!card) {
    return null
  }
  return (
    <div className="flex flex-col gap-2 text-sm" data-tone={card.tone}>
      <div className="flex flex-col gap-0.5">
        <p className="font-semibold leading-snug">{card.title}</p>
        {card.subtitle ? <p className="text-xs text-muted-foreground">{card.subtitle}</p> : null}
      </div>
      {card.text ? <p className="whitespace-pre-wrap leading-relaxed">{card.text}</p> : null}
      {card.items?.length ? (
        <ul className="ms-4 list-disc space-y-0.5 text-sm">
          {card.items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}
      {card.buttons?.length ? (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {card.buttons.map((button) => (
            <Button
              key={button.id}
              type="button"
              size="xs"
              variant={button.primary ? 'default' : 'outline'}
              disabled={busy !== null}
              onClick={() => onPress(button.id)}
            >
              {button.label}
            </Button>
          ))}
        </div>
      ) : null}
      {card.note ? <p className="text-xs text-muted-foreground">{card.note}</p> : null}
    </div>
  )
}

/** Text a plugin's `contributes.chatLinks` pattern matched: a link once the plugin knows it. */
export function NativeChatPluginLink({
  pluginKey,
  linkId,
  text,
  children
}: {
  pluginKey: string
  linkId: string
  text: string
  children: ReactNode
}): ReactNode {
  const t = useTranslate()
  const workspaceId = useChatWorkspaceId()
  const known = usePluginChatLinkKnown(pluginKey, linkId, workspaceId, text)
  const revision = usePluginChatLinkRevision(pluginKey)
  const onLinkClick = useNativeChatLinkClick()
  // Why keyed: a streamed match can grow ("Q1" → "Q12") in the same span, and its card must follow;
  // so must the card of an updated plugin.
  const cardKey = `${workspaceId ?? ''}\u0000${revision}\u0000${text}`
  const [keyedCard, setKeyedCard] = useState<{ key: string; state: CardState }>({
    key: cardKey,
    state: IDLE
  })
  const cardState = keyedCard.key === cardKey ? keyedCard.state : IDLE
  const setCardFor = (key: string, state: CardState): void =>
    setKeyedCard((previous) => (previous.key === key ? { key, state } : previous))
  const [busy, setBusy] = useState<string | null>(null)
  const [side, setSide] = useState<'top' | 'bottom'>('bottom')
  const {
    open: previewOpen,
    anchorRef,
    contentRef,
    keepFocus,
    onOpenChange,
    linkProps,
    contentProps,
    tabIntoCard
  } = usePluginLinkCardOpen((box) => {
    // Why measured: a card with buttons needs the taller side, or its answers scroll out of view.
    if (box) {
      setSide(box.top > window.innerHeight - box.bottom ? 'top' : 'bottom')
    }
    // Why: a failed card gets another try each time the preview opens.
    if (cardState.status === 'failed') {
      setCardFor(cardKey, IDLE)
    }
  })

  // Why an effect and not the open event: an open preview reports no second open, so a card whose
  // text grows under it (streaming) is asked for here too.
  const status = cardState.status
  useEffect(() => {
    if (!previewOpen || known !== 'yes' || status !== 'idle') {
      return
    }
    const key = cardKey
    const settle = (state: CardState): void =>
      setKeyedCard((previous) => (previous.key === key ? { key, state } : previous))
    setKeyedCard({ key, state: { status: 'loading' } })
    requestPluginChatLink(pluginKey, { link: linkId, kind: 'card', text, workspaceId })
      .then((answer) =>
        settle({ status: 'ready', card: answer.kind === 'card' ? answer.card : null })
      )
      .catch(() => settle({ status: 'failed' }))
  }, [previewOpen, known, status, cardKey, pluginKey, linkId, text, workspaceId])

  if (known !== 'yes') {
    return <>{children}</>
  }

  const press = (button: string): void => {
    const key = cardKey
    setBusy(button)
    requestPluginChatLink(pluginKey, { link: linkId, kind: 'press', text, button, workspaceId })
      .then((answer) => {
        if (answer.kind !== 'press') {
          return
        }
        if (answer.result.card !== undefined) {
          if (answer.result.card === null) {
            keepFocus()
          }
          setCardFor(key, { status: 'ready', card: answer.result.card })
        }
        if (answer.result.message) {
          toast.success(answer.result.message)
        }
      })
      .catch((error: unknown) =>
        toast.error(
          t('components.native-chat.pluginLink.pressFailed', 'The plugin could not do that.'),
          { description: error instanceof Error ? error.message : undefined }
        )
      )
      .finally(() => setBusy(null))
  }

  const openFailedMessage = t(
    'components.native-chat.pluginLink.openFailed',
    'Could not open {{text}}.',
    { text }
  )

  const run = (action: PluginChatLinkAction, event: React.MouseEvent<HTMLElement>): void => {
    if (action.kind === 'panel') {
      const plugin = usePluginPanelsStore
        .getState()
        .plugins.find((entry) => entry.pluginKey === pluginKey)
      const panel = plugin?.panels.find((entry) => entry.id === action.panel)
      if (!panel) {
        toast.error(openFailedMessage)
        return
      }
      appStoreActions.setRightSidebarTab(panel.tabKey)
      appStoreActions.setRightSidebarOpen(true)
      return
    }
    if (action.kind === 'url') {
      // Why: where the chat's handler leaves a click to the anchor (a chat whose project moved to
      // WSL), this link has no href to follow.
      let handled = false
      const click: React.MouseEvent<HTMLElement> = Object.create(event, {
        preventDefault: {
          value: () => {
            handled = true
          }
        }
      })
      onLinkClick?.(click, action.url)
      if (!handled) {
        openAppHttpLink(action.url, { worktreeId: workspaceId, event, localSource: true })
      }
      return
    }
    if (action.kind === 'file') {
      onLinkClick?.(event, fileHref(action.path, action.line))
    }
  }

  const open = (event: React.MouseEvent<HTMLElement>): void => {
    event.preventDefault()
    // Why: the answer arrives after dispatch, when React has cleared `currentTarget`.
    const pending: React.MouseEvent<HTMLElement> = Object.create(event, {
      currentTarget: { value: event.currentTarget }
    })
    requestPluginChatLink(pluginKey, { link: linkId, kind: 'open', text, workspaceId })
      .then((answer) => {
        if (answer.kind === 'open') {
          run(answer.action, pending)
        }
      })
      .catch((error: unknown) =>
        toast.error(openFailedMessage, {
          description: error instanceof Error ? error.message : undefined
        })
      )
  }

  return (
    <Popover open={previewOpen} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>
        <a
          ref={anchorRef}
          role="link"
          tabIndex={0}
          data-plugin-chat-link={`${pluginKey} ${linkId}`}
          className="cursor-pointer text-primary underline decoration-dotted underline-offset-2 hover:text-primary/80"
          {...linkProps}
          onClick={open}
          onKeyDown={(event) => {
            if (!tabIntoCard(event) && event.key === 'Enter') {
              event.currentTarget.click()
            }
          }}
        >
          {children}
        </a>
      </PopoverAnchor>
      {cardState.status === 'ready' && cardState.card === null ? null : (
        <PopoverContent
          {...contentProps}
          ref={contentRef}
          aria-label={text}
          side={side}
          align="start"
          sideOffset={CARD_OFFSET}
          collisionPadding={WINDOW_MARGIN}
          className="flex max-h-(--radix-popover-content-available-height) w-96 max-w-[calc(100vw-1rem)] flex-col"
        >
          <div className="scrollbar-sleek min-h-0 overflow-y-auto p-4">
            <PluginLinkCardBody state={cardState} busy={busy} onPress={press} />
          </div>
        </PopoverContent>
      )}
    </Popover>
  )
}
