import React, { useState } from 'react'
import { ChevronDown, ChevronRight, Wrench } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { ArchivedWorktreeChatMessage } from '../../../../shared/archived-worktree-chats/archived-worktree-chat-types'

function formatMessageTime(iso: string | undefined): string | null {
  if (!iso) {
    return null
  }
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return null
  }
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export const ArchivedChatMessageCard = React.memo(function ArchivedChatMessageCard({
  message
}: {
  message: ArchivedWorktreeChatMessage
}): React.JSX.Element {
  const t = useTranslate()
  const [showThinking, setShowThinking] = useState(false)
  const [showTools, setShowTools] = useState(false)
  const isUser = message.role === 'user'
  const isSystem = message.role === 'system'
  const timeLabel = formatMessageTime(message.timestamp)

  return (
    <div
      className={cn(
        'rounded-lg border px-4 py-3 text-sm',
        isUser
          ? 'border-border bg-muted/50'
          : isSystem
            ? 'border-border/70 bg-muted/30 text-muted-foreground'
            : 'border-border/60 bg-card'
      )}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-semibold text-foreground">
          {isUser
            ? t('archivedWorktreeChats.preview.roleUser', 'You')
            : isSystem
              ? t('archivedWorktreeChats.preview.roleSystem', 'System')
              : t('archivedWorktreeChats.preview.roleAssistant', 'Assistant')}
        </span>
        {timeLabel ? <span className="tabular-nums">{timeLabel}</span> : null}
      </div>

      {message.thinking ? (
        <div className="mb-2">
          <button
            type="button"
            onClick={() => setShowThinking((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {showThinking ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
            {t('archivedWorktreeChats.preview.thinkingLabel', 'Reasoning')}
          </button>
          {showThinking ? (
            <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap rounded-md border border-border/60 bg-muted/40 p-2.5 font-mono text-xs text-muted-foreground">
              {message.thinking}
            </pre>
          ) : null}
        </div>
      ) : null}

      {message.text ? (
        <div className="whitespace-pre-wrap break-words leading-relaxed text-foreground">
          {message.text}
        </div>
      ) : null}

      {message.toolCalls && message.toolCalls.length > 0 ? (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowTools((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {showTools ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
            <Wrench className="size-3" />
            {t('archivedWorktreeChats.preview.toolCallsCount', '{{count}} tool call(s)', {
              count: message.toolCalls.length
            })}
          </button>
          {showTools ? (
            <div className="mt-1.5 space-y-1.5">
              {message.toolCalls.map((call, idx) => (
                <div
                  key={`${call.name}-${idx}`}
                  className="rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 font-mono text-xs"
                >
                  <div className="font-medium text-foreground">{call.name}</div>
                  {call.inputPreview ? (
                    <div className="mt-0.5 break-all text-muted-foreground">
                      {call.inputPreview}
                    </div>
                  ) : null}
                  {call.outputPreview ? (
                    <div className="mt-1 border-t border-border/50 pt-1 break-all text-muted-foreground">
                      {call.outputPreview}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
})
