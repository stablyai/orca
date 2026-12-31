import { useEffect, useState } from 'react'
import { MessageCircle, Loader2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { NativeChatPromptPill } from './composer/editor/NativeChatPromptPill'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ConversationReferencePage } from '#shared/conversation-reference'
import { aiVaultAgentLabel, isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { errorMessage } from '#shared/errors/error-message'

type Preview =
  | { status: 'loading'; page?: ConversationReferencePage }
  | { status: 'ready'; page: ConversationReferencePage }
  | { status: 'changed' | 'unavailable'; page?: never }

export function NativeChatConversationReference({
  uri,
  title,
  selected = false
}: {
  uri: string
  title: string
  selected?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="inline max-w-full align-baseline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-full"
        data-native-chat-conversation-reference={uri}
        aria-haspopup="dialog"
        aria-label={t(
          'components.native-chat.conversationReference.preview',
          'Preview conversation “{{title}}”',
          { title }
        )}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setOpen(true)
        }}
      >
        <NativeChatPromptPill
          icon={MessageCircle}
          label={title}
          selected={selected}
          title={title}
        />
      </button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <ConversationPreview key={uri} uri={uri} title={title} />
        </Dialog>
      )}
    </>
  )
}

function ConversationPreview({ uri, title }: { uri: string; title: string }): React.JSX.Element {
  const t = useTranslate()
  const [preview, setPreview] = useState<Preview>({ status: 'loading' })
  useEffect(() => {
    if (preview.status !== 'loading') {
      return
    }
    let active = true
    const previous = preview.page
    const read = async (): Promise<void> => {
      try {
        const page = await window.api.aiVault.readConversationReference({
          reference: uri,
          ...(previous?.nextCursor ? { cursor: previous.nextCursor } : {})
        })
        if (!active) {
          return
        }
        if (page.reference.uri !== uri) {
          setPreview({ status: 'changed' })
          return
        }
        setPreview({
          status: 'ready',
          page: previous
            ? {
                ...page,
                messages: [...previous.messages, ...page.messages],
                warnings: [...new Set([...previous.warnings, ...page.warnings])]
              }
            : page
        })
      } catch (failure) {
        if (active) {
          setPreview({
            status: /changed|no longer matches|invalid conversation cursor/i.test(
              errorMessage(failure)
            )
              ? 'changed'
              : 'unavailable'
          })
        }
      }
    }
    void read()
    return () => {
      active = false
    }
  }, [uri, preview])
  const { page, status } = preview
  const retry = status === 'changed' || status === 'unavailable'
  return (
    <DialogContent className="max-h-[80vh] sm:max-w-2xl [overflow-wrap:anywhere]" scrollable>
      <DialogHeader>
        <DialogTitle className="mr-5">{title}</DialogTitle>
        <DialogDescription>
          {t(
            'components.native-chat.conversationReference.source',
            'Preview only. The agent can read the linked conversation after you send the message, if it has access.'
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-4 text-sm">
        {page && <ConversationMessages page={page} />}
        {retry && (
          <p role="alert" className="text-sm text-destructive">
            {status === 'changed'
              ? t(
                  'components.native-chat.conversationReference.changed',
                  'The source changed. Retry to preview it from the beginning.'
                )
              : t(
                  'components.native-chat.conversationReference.readFailed',
                  'Unable to read this conversation. Check your access and the source connection, then retry.'
                )}
          </p>
        )}
        {status === 'loading' && (
          <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2
              aria-hidden="true"
              className="size-4 animate-spin motion-reduce:animate-none"
            />
            {t('components.native-chat.conversationReference.loading', 'Reading conversation')}
          </div>
        )}
        {status !== 'loading' && (retry || page?.nextCursor) && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPreview({ status: 'loading', page })}
          >
            {retry
              ? t('components.native-chat.conversationReference.retry', 'Retry')
              : t('components.native-chat.conversationReference.more', 'Load more')}
          </Button>
        )}
      </div>
    </DialogContent>
  )
}

function ConversationMessages({ page }: { page: ConversationReferencePage }): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const { messages, reference, project } = page
  const first = messages[0]
  const last = messages.at(-1)
  const agent = isAiVaultAgent(reference.agent)
    ? aiVaultAgentLabel(reference.agent)
    : reference.agent
  const timestamp = first?.timestamp ? Date.parse(first.timestamp) : Number.NaN
  const date = Number.isFinite(timestamp)
    ? new Date(timestamp).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
    : null
  return (
    <>
      <div
        role="status"
        className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground"
      >
        <span className="font-medium text-foreground">{agent}</span>
        {project && <bdi>{project}</bdi>}
        {date && <time dateTime={first?.timestamp ?? undefined}>{date}</time>}
        {first && last && (
          <span>
            {t(
              'components.native-chat.conversationReference.range',
              'Showing messages {{first}}–{{last}}',
              { first: first.messageIndex + 1, last: last.messageIndex + 1 }
            )}
          </span>
        )}
      </div>
      {!first && (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.native-chat.conversationReference.empty',
            'This conversation has no readable text.'
          )}
        </p>
      )}
      {messages.map((message) => (
        <div
          key={`${message.messageIndex}:${message.textOffset}`}
          className="space-y-1 border-b border-border pb-3"
        >
          <div className="text-xs font-medium text-muted-foreground">
            {message.role === 'user'
              ? t('components.native-chat.conversationReference.user', 'User')
              : message.role === 'assistant'
                ? t('components.native-chat.conversationReference.assistant', 'Assistant')
                : t('components.native-chat.conversationReference.tool', 'Tool')}
          </div>
          <div className="whitespace-pre-wrap select-text">{message.text}</div>
        </div>
      ))}
      {page.warnings.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.native-chat.conversationReference.shortened',
            'Some source content may be incomplete.'
          )}
        </p>
      )}
    </>
  )
}
