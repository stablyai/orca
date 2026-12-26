import { useContext, useState } from 'react'
import { NativeChatAttachmentZip } from '@/components/native-chat/media/files/NativeChatAttachmentZip'
import { nativeChatAttachmentPaths } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import { ChevronRight, ListTodo } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openAgentMessageSender } from '@/lib/agent-session/open/open-agent-message-sender'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentMessageSource } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import {
  foldedMailSenderLabel,
  type FoldedMailItem
} from '../../../../../../shared/agent-session/view/messages/folded-mail-card'
import { useAgentMessageSenderName } from '@/lib/agent-session/senders/native-chat-agent-message-sender-label'
import { useAgentMessageSenderOpens } from '../agent-senders/native-chat-agent-message-sender-view'
import { NativeChatToolRunWindowContext } from '../../tools/runs/native-chat-tool-run-window-context'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { nativeChatTimelineChevronStateClass } from '../events/native-chat-timeline-row'
import { BOT_ROW_TILE, FoldedMailSenderGlyph } from './NativeChatFoldedMailIcons'

/** One message of an open folded mail card: its sender, type and subject, opening to its body. */
export function NativeChatFoldedMailMessageRow({
  from,
  item,
  attachmentTarget,
  worktreeId,
  target,
  fallback,
  isItemMail,
  itemLabel
}: {
  from: AgentMessageSource
  item: FoldedMailItem
  attachmentTarget?: RuntimeClientTarget
  worktreeId: string | null
  target?: RuntimeClientTarget
  fallback: string
  isItemMail: boolean
  itemLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const { findActive } = useContext(NativeChatToolRunWindowContext)
  const [open, setOpen] = useState(false)
  const resolvedName = useAgentMessageSenderName(item.sender, worktreeId, target)
  const label = isItemMail ? itemLabel : foldedMailSenderLabel(item.sender, resolvedName, fallback)
  const senderOpens = useAgentMessageSenderOpens(item.sender, worktreeId, target)
  const opens = !isItemMail && senderOpens
  const hasBody = item.body.length > 0
  const bodyShown = hasBody && (open || findActive)
  return (
    <div data-testid="folded-mail-item">
      <div
        className={cn(
          'group/timeline-row relative flex min-h-6 items-center gap-2 rounded-md px-1.5 py-0.5 text-sm leading-snug',
          hasBody && 'hover:bg-foreground/[0.04]'
        )}
      >
        {hasBody ? (
          <button
            type="button"
            aria-expanded={bodyShown}
            className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setOpen((current) => !current)}
          >
            <span className="sr-only">
              {[label, item.typeLabel, item.subject].filter(Boolean).join(', ')}
            </span>
          </button>
        ) : null}
        <span
          className={cn(
            'relative flex size-4 shrink-0 items-center justify-center',
            hasBody && 'pointer-events-none'
          )}
        >
          {isItemMail ? (
            <ListTodo className="size-3.5 text-chat-foreground-faint" aria-hidden />
          ) : (
            <FoldedMailSenderGlyph
              sender={item.sender}
              worktreeId={worktreeId}
              target={target}
              size={14}
              botTileClassName={BOT_ROW_TILE}
            />
          )}
        </span>
        {opens && worktreeId ? (
          <button
            type="button"
            aria-label={t('components.native-chat.agentMessage.open', 'Open {{name}}', {
              name: label
            })}
            title={label}
            className="relative shrink-0 rounded-sm font-medium whitespace-nowrap text-chat-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() =>
              void openAgentMessageSender(
                from,
                item.sender,
                worktreeId,
                target,
                undefined,
                resolvedName
              )
            }
          >
            {label}
          </button>
        ) : (
          <span
            className={cn(
              'relative shrink-0 font-medium whitespace-nowrap text-chat-foreground',
              hasBody && 'pointer-events-none'
            )}
          >
            {label}
          </span>
        )}
        {item.typeLabel ? (
          <span
            className={cn(
              'relative shrink-0 rounded bg-foreground/[0.06] px-1.5 py-px text-2xs leading-4 whitespace-nowrap text-chat-foreground-faint dark:bg-foreground/[0.08]',
              hasBody && 'pointer-events-none'
            )}
          >
            {item.typeLabel}
          </span>
        ) : null}
        {item.subject ? (
          <span
            title={item.subject}
            className={cn(
              'relative min-w-0 flex-1 truncate text-chat-foreground-faint',
              hasBody && 'pointer-events-none'
            )}
          >
            {item.subject}
          </span>
        ) : null}
        {hasBody ? (
          <ChevronRight
            aria-hidden
            className={cn(
              'relative ml-auto pointer-events-none size-3 shrink-0 text-chat-foreground-faint transition-transform dark:text-chat-foreground-faint/70',
              nativeChatTimelineChevronStateClass(bodyShown)
            )}
          />
        ) : null}
      </div>
      {bodyShown ? (
        <div className="mt-0.5 mb-1 ml-6 rounded-md bg-foreground/[0.035] px-2 py-1.5 text-sm dark:bg-foreground/[0.045]">
          <NativeChatMarkdown
            rowKey={`${item.messageId}:body`}
            content={item.body}
            variant="document"
            className="text-sm"
            renderCodeBlock={NativeChatCodeBlock}
          />
          {attachmentTarget ? (
            <NativeChatAttachmentZip
              paths={nativeChatAttachmentPaths(item.body)}
              target={attachmentTarget}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
