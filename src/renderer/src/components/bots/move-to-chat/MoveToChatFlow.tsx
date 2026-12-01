import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import type { BotChatRow } from '../../../../../shared/bots/bot-chat-row'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { botErrorMessage } from '../bot-presentation'
import { closeMoveToChat, type MoveToChatRequest } from './move-to-chat-open'
import { worktreeChatPlacement } from './move-to-chat-worktree'

async function saveChatPlacement(
  request: MoveToChatRequest,
  chatId: string | null,
  onFailure: (error: unknown) => void,
  onSettled: () => void
): Promise<void> {
  try {
    await worktreeChatPlacement(request, chatId)
    closeMoveToChat()
  } catch (error) {
    onFailure(error)
  } finally {
    onSettled()
  }
}

export function MoveToChatFlow({ request }: { request: MoveToChatRequest }): React.JSX.Element {
  const t = useTranslate()
  const [chats, setChats] = useState<BotChatRow[]>([])
  const [current, setCurrent] = useState<string | null>(null)
  const [selected, setSelected] = useState('automatic')
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const selectRef = useRef<HTMLButtonElement>(null)
  const automatic = t('bots.moveToChat.automatic', 'Automatic placement')

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoaded(false)
    setFailure(null)
    void Promise.all([
      callBotRpc<{ chats: BotChatRow[] }>(request.bot, 'bots.chats', { botId: request.bot.id }),
      worktreeChatPlacement(request)
    ])
      .then(([list, shown]) => {
        if (!active) {
          return
        }
        const available = list.chats.filter((chat) => !chat.closed)
        const placement = shown.worktree.botChat
        const chatId =
          placement?.homeWorkspaceId === folderWorkspaceKey(request.bot.folderWorkspaceId)
            ? placement.chatId
            : null
        setLoaded(true)
        setChats(available)
        setCurrent(chatId)
        setSelected(
          chatId && available.some((chat) => chat.id === chatId) ? `chat:${chatId}` : 'automatic'
        )
        setLoading(false)
      })
      .catch((error: unknown) => {
        if (active) {
          setFailure(
            t('bots.moveToChat.loadFailed', 'Could not load chat placement. {{reason}}', {
              reason: botErrorMessage(error)
            })
          )
          setLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [request, attempt, t])

  useEffect(() => {
    if (!loading) {
      selectRef.current?.focus({ preventScroll: true })
    }
  }, [loading])

  const currentValue = current ? `chat:${current}` : 'automatic'
  const currentChat = chats.find((chat) => chat.id === current)
  const chatName = (chat: BotChatRow): string =>
    chat.home
      ? t('bots.moveToChat.home', 'Home')
      : chat.title || t('bots.moveToChat.untitled', 'Untitled chat')
  const currentName = current
    ? currentChat
      ? chatName(currentChat)
      : t('bots.moveToChat.unavailable', 'Unavailable chat (shown under Home)')
    : automatic

  const submit = async (): Promise<void> => {
    if (!loaded || loading || busy || selected === currentValue) {
      return
    }
    setBusy(true)
    setFailure(null)
    await saveChatPlacement(
      request,
      selected === 'automatic' ? null : selected.slice(5),
      (error) =>
        setFailure(
          t('bots.moveToChat.saveFailed', 'Could not confirm the move. {{reason}}', {
            reason: botErrorMessage(error)
          })
        ),
      () => setBusy(false)
    )
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          closeMoveToChat()
        }
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const origin = request.returnFocus
          const moved = document.querySelector<HTMLElement>(
            `[data-worktree-context-menu-identity="${CSS.escape(getWorktreeHostIdentity(request.worktree))}"]`
          )
          const target = origin?.isConnected
            ? origin
            : (moved?.querySelector<HTMLElement>('[tabindex="0"], button') ??
              moved ??
              request.fallbackFocus)
          if (target?.isConnected) {
            target.focus({ preventScroll: true })
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('bots.moveToChat.title', 'Move to chat')}</DialogTitle>
          <DialogDescription>
            {t('bots.moveToChat.description', 'Choose a chat in {{bot}} for {{workspace}}.', {
              bot: request.bot.name,
              workspace: request.worktree.displayName
            })}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          {loading ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('bots.moveToChat.loading', 'Loading chats…')}
            </p>
          ) : loaded ? (
            <>
              <p className="text-sm text-muted-foreground">
                {t('bots.moveToChat.current', 'Current: {{chat}}', { chat: currentName })}
              </p>
              <div className="space-y-2">
                <Label htmlFor="move-to-chat-destination">
                  {t('bots.moveToChat.destination', 'Destination')}
                </Label>
                <Select value={selected} onValueChange={setSelected} disabled={busy}>
                  <SelectTrigger id="move-to-chat-destination" ref={selectRef} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[
                      { value: 'automatic', label: automatic },
                      ...chats.map((chat) => ({ value: `chat:${chat.id}`, label: chatName(chat) }))
                    ].map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.value === currentValue
                          ? t('bots.moveToChat.currentOption', '{{chat}} (current)', {
                              chat: item.label
                            })
                          : item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'bots.moveToChat.automaticNote',
                    'Automatic placement follows worker activity. Choosing Home keeps this workspace in Home.'
                  )}
                </p>
              </div>
            </>
          ) : null}
          {failure ? (
            <div role="alert" className="space-y-2 text-sm text-destructive">
              <p>{failure}</p>
              <Button
                type="button"
                variant="outline"
                disabled={busy || loading}
                onClick={() => setAttempt((value) => value + 1)}
              >
                {t('bots.moveToChat.reload', 'Reload chats')}
              </Button>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={closeMoveToChat}>
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              type="submit"
              disabled={!loaded || loading || busy || selected === currentValue}
            >
              {busy ? t('bots.moveToChat.moving', 'Moving…') : t('bots.moveToChat.move', 'Move')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
