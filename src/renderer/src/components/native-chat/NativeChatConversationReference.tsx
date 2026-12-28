import { useContext, useEffect, useEffectEvent, useMemo, useState } from 'react'
import { MessageCircle, Loader2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { useTranslate, useIntlLocale } from '@/i18n/use-translate'
import {
  parseConversationReferenceUri,
  type ConversationReferencePage,
  type ConversationReferenceRead
} from '#shared/conversation-reference'
import { NativeChatPromptPillRemoveButton } from './NativeChatPromptPillRemoveButton'
import { NativeChatHeldTextSessionContext } from './markdown/native-chat-reply-reveals'
import { pollConversationReference, useReferenceRead } from './use-reference-read'
import { NativeChatGalleryMessageContext } from './media/images/gallery/native-chat-image-gallery-context'

type Props = {
  uri: string
  title: string
  selected?: boolean
  onRemove?: () => void
  draft?: boolean
  citation?: string
}
type Activity = NonNullable<ConversationReferenceRead['activity']>
type State = NonNullable<ConversationReferencePage['activity']>

export function NativeChatConversationReference(props: Props): React.JSX.Element {
  const sessionId = useContext(NativeChatHeldTextSessionContext)
  const messageId = useContext(NativeChatGalleryMessageContext)
  const { uri, citation } = props
  const activity = useMemo(
    () => (sessionId && messageId && !props.draft ? { sessionId, messageId, citation } : undefined),
    [sessionId, messageId, citation, props.draft]
  )
  if (citation && !activity) {
    return <span>{props.title}</span>
  }
  return <ReferenceButton key={JSON.stringify([uri, activity])} {...props} activity={activity} />
}

function ReferenceButton({
  uri,
  title,
  selected,
  onRemove,
  activity,
  citation
}: Props & { activity?: Activity }): React.JSX.Element {
  const read = useReferenceRead()
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<State>()
  useEffect(() => {
    if (!activity || citation || open) {
      return
    }
    let active = true
    const refresh = async () => {
      if (active) {
        try {
          const page = await read({
            reference: uri,
            activity
          })
          if (active && page.reference.uri === uri) {
            setState(page.activity)
          }
        } catch {
          if (active) {
            setState((current) => ({ count: current?.count ?? 0, state: 'failed' }))
          }
        }
      }
    }
    const stop = pollConversationReference(refresh, 3500, true)
    return () => {
      active = false
      stop?.()
    }
  }, [uri, activity, citation, open, read])
  const retry = state?.state === 'failed' || state?.state === 'unavailable'
  const label =
    state?.state === 'reading'
      ? t('components.native-chat.conversationReference.reading', 'Reading…')
      : state?.state === 'unavailable'
        ? t('components.native-chat.conversationReference.missing', 'Source unavailable')
        : state?.state === 'failed'
          ? t('components.native-chat.conversationReference.failed', 'Read failed')
          : state?.count
            ? t('components.native-chat.conversationReference.count', '{{count}} read', {
                count: state.count
              })
            : t('components.native-chat.conversationReference.added', 'Added')
  return (
    <>
      <Badge variant="promptPill" data-selected={selected}>
        <button
          type="button"
          className="inline-flex min-w-0 items-center gap-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-native-chat-conversation-reference={uri}
          aria-haspopup="dialog"
          title={title}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setOpen(true)
          }}
        >
          <MessageCircle aria-hidden="true" className="size-3 shrink-0" />
          <span className="truncate">{title}</span>
          {!citation && (
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {label}
              {retry
                ? ` · ${t('components.native-chat.conversationReference.retry', 'Retry')}`
                : ''}
            </span>
          )}
        </button>
        {onRemove && (
          <NativeChatPromptPillRemoveButton
            label={t(
              'components.native-chat.conversationReference.remove',
              'Remove conversation reference'
            )}
            onRemove={onRemove}
          />
        )}
      </Badge>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <Preview
            uri={uri}
            title={title}
            activity={activity}
            retry={retry}
            failed={() =>
              setState((current) => ({ state: 'unavailable', count: current?.count ?? 0 }))
            }
            recovered={() =>
              setState((current) =>
                current?.count ? { state: 'read', count: current.count } : undefined
              )
            }
          />
        </Dialog>
      )}
    </>
  )
}

type View = {
  page?: ConversationReferencePage
  action: 'start' | 'more' | 'ready' | 'error' | 'retry'
}
function Preview({
  uri,
  title,
  activity,
  retry,
  failed,
  recovered
}: Props & {
  activity?: Activity
  retry: boolean
  failed: () => void
  recovered: () => void
}): React.JSX.Element {
  const read = useReferenceRead()
  const t = useTranslate()
  const locale = useIntlLocale()
  const [view, setView] = useState<View>({
    action: retry && activity && !activity.citation ? 'retry' : 'start'
  })
  const { page, action } = view
  const busy = action !== 'ready' && action !== 'error'
  const citation = activity?.citation
  const success = useEffectEvent(recovered)
  const failure = useEffectEvent(failed)
  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const previous = action === 'more' ? page : undefined
        const result = await read({
          reference: uri,
          ...(previous?.nextCursor
            ? { cursor: previous.nextCursor, version: previous.version }
            : {}),
          ...(citation
            ? { activity }
            : action === 'retry' && activity
              ? { activity: { ...activity, retry: true } }
              : {})
        })
        if (!active) {
          return
        }
        if (
          result.reference.uri !== uri ||
          (previous?.version && previous.version !== result.version)
        ) {
          failure()
          setView({ action: 'error' })
          return
        }
        // Revalidate access without disturbing selection or appending a page from another revision.
        if (action === 'ready' && result.version === page?.version) {
          return
        }
        if (result.activity) {
          setView({ action: 'start' })
          return
        }
        success()
        setView({
          action: 'ready',
          page: previous
            ? {
                ...result,
                messages: [...previous.messages, ...result.messages],
                warnings: [...new Set([...previous.warnings, ...result.warnings])]
              }
            : result
        })
      } catch {
        if (active) {
          failure()
          setView({ action: 'error' })
        }
      }
    }
    const stop = action === 'ready' ? pollConversationReference(load, 5000, false) : undefined
    if (action !== 'ready' && action !== 'error') {
      void load()
    }
    return () => {
      active = false
      stop?.()
    }
  }, [action, activity, citation, page, uri, read])
  return (
    <DialogContent className="max-h-[80vh] sm:max-w-2xl [overflow-wrap:anywhere]" scrollable>
      <DialogHeader>
        <DialogTitle className="mr-5">{page?.reference.title ?? title}</DialogTitle>
        <DialogDescription>
          {page
            ? [
                page.reference.agent,
                page.project,
                parseConversationReferenceUri(uri)?.id.slice(0, 8),
                page.follow === 'snapshot' &&
                  t('components.native-chat.conversationReference.fixed', 'Fixed version')
              ]
                .filter(Boolean)
                .join(' · ')
            : t('components.native-chat.conversationReference.source', 'Referenced conversation')}
        </DialogDescription>
      </DialogHeader>
      {page && (
        <div className="min-w-0 space-y-3 text-sm">
          {page.messages.map((m) => (
            <div
              key={`${m.messageIndex}:${m.textOffset}`}
              data-source-message={m.messageIndex}
              className={
                citation
                  ? 'space-y-1 rounded-md bg-accent p-3 ring-1 ring-ring'
                  : 'space-y-1 border-b border-border pb-3'
              }
            >
              <div className="text-xs font-medium text-muted-foreground">
                #{m.messageIndex + 1} ·{' '}
                {m.role === 'user'
                  ? t('components.native-chat.conversationReference.user', 'User')
                  : m.role === 'assistant'
                    ? t('components.native-chat.conversationReference.assistant', 'Assistant')
                    : t('components.native-chat.conversationReference.tool', 'Tool')}{' '}
                {m.timestamp && new Date(m.timestamp).toLocaleString(locale)}{' '}
                {m.textOffset ? ` +${m.textOffset}` : ''}
              </div>
              <div className="whitespace-pre-wrap select-text">{m.text}</div>
            </div>
          ))}
          {page.warnings.map((w) => (
            <p key={w} className="text-xs text-muted-foreground">
              {w}
            </p>
          ))}
          {!busy && !page.messages.length && (
            <p className="text-xs text-muted-foreground">
              {t(
                'components.native-chat.conversationReference.empty',
                'This conversation has no readable text.'
              )}
            </p>
          )}
          {page.nextCursor && !busy && !citation && (
            <Button variant="outline" size="sm" onClick={() => setView({ action: 'more', page })}>
              {t('components.native-chat.conversationReference.more', 'Load more')}
            </Button>
          )}
        </div>
      )}
      {busy && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
          {t('components.native-chat.conversationReference.loading', 'Reading conversation')}
        </p>
      )}
      {action === 'error' && (
        <>
          <p role="alert" className="text-sm text-destructive">
            {t(
              'components.native-chat.conversationReference.changed',
              'Source unavailable or changed. Retry or attach it again.'
            )}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setView({ action: retry && activity && !activity.citation ? 'retry' : 'start' })
            }}
          >
            {t('components.native-chat.conversationReference.retry', 'Retry')}
          </Button>
        </>
      )}
    </DialogContent>
  )
}
