// The words of something the person said in the chat: their prompts, and their comments on items.
import { useMemo, type ReactNode } from 'react'
import type { NativeChatBlock } from '#shared/native-chat/native-chat-types'
import { occurrenceKeyed } from '#shared/native-chat/input/task-lists/native-chat-task-list'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { NativeChatImageAttachments } from '../../media/images/NativeChatImageAttachments'
import {
  AttachmentButton,
  NativeChatTextAttachments
} from '../../media/text/NativeChatTextAttachments'
import { NativeChatUserMessageFold } from './NativeChatUserMessageFold'
import type { CodexQuestionReply } from '#shared/native-chat/transcript/messages/native-chat-codex-question-replies'
import { nativeChatAttachmentPaths } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import { isAgentInlineImagePath } from '#shared/native-chat/input/composer/agent-inline-image-types'

// Path detection on a huge paste would cost a visible pause on every render.
const MAX_PATH_LINK_TEXT_LENGTH = 16_000

export function NativeChatUserMessageBody({
  messageId,
  prose,
  replyQuote,
  markdown,
  replies,
  drawnMarkdown,
  structuredAttachments = false,
  runtimeContext,
  stagedScope,
  onRefolded
}: {
  messageId: string
  prose?: NativeChatBlock[]
  replyQuote?: ReactNode
  markdown: string
  replies?: readonly CodexQuestionReply[] | null
  /** A Slack message's drawn form; copy and folding keep `markdown`. */
  drawnMarkdown?: string
  structuredAttachments?: boolean
  runtimeContext?: RuntimeFileOperationArgs | null
  stagedScope?: string | null
  onRefolded?: () => void
}): React.JSX.Element {
  const content = drawnMarkdown ?? markdown
  // The stored JSON escapes line breaks and includes IDs that the bubble never draws.
  const foldText = useMemo(
    () => replies?.map(({ question, answer }) => `${question}\n${answer}`).join('\n\n') ?? markdown,
    [markdown, replies]
  )
  // A launch prompt is text only, so its images arrive as `@` paths.
  const drawsImages = !replies && structuredAttachments && runtimeContext !== undefined
  const imagePaths = useMemo(
    () =>
      drawsImages
        ? new Set(nativeChatAttachmentPaths(content).filter(isAgentInlineImagePath))
        : undefined,
    [content, drawsImages]
  )
  // One group keeps the message viewer and annotation numbering shared across both sources.
  const blocks = useMemo(() => {
    if (!imagePaths?.size) {
      return prose
    }
    const extra = new Set(imagePaths)
    for (const block of prose ?? []) {
      if (block.type === 'image-ref' && block.path) {
        extra.delete(block.path)
      }
    }
    return [
      ...(prose ?? []),
      ...Array.from(extra, (path) => ({ type: 'image-ref' as const, path }))
    ]
  }, [imagePaths, prose])
  const imageCount =
    blocks?.reduce((count, block) => (block.type === 'image-ref' ? count + 1 : count), 0) ?? 0
  const renderText = (text: string, rowKey = messageId) => (
    <NativeChatMarkdown
      rowKey={rowKey}
      data-native-chat-find-entry={messageId}
      content={text}
      imageCount={imageCount && text.includes('[Image #') ? imageCount : 0}
      variant="document"
      slackMentions={drawnMarkdown !== undefined}
      className="text-sm"
      renderCodeBlock={NativeChatCodeBlock}
      linkifyFilePaths={text.length <= MAX_PATH_LINK_TEXT_LENGTH}
    />
  )
  return (
    <>
      {blocks && imageCount > 0 ? (
        <NativeChatImageAttachments
          blocks={blocks}
          runtimeContext={runtimeContext}
          stagedScope={stagedScope}
          renderUnavailable={(path) =>
            path && imagePaths?.has(path) ? (
              <AttachmentButton
                path={path}
                runtimeContext={runtimeContext}
                stagedScope={stagedScope}
              />
            ) : null
          }
        />
      ) : null}
      {replyQuote}
      <NativeChatUserMessageFold
        messageId={messageId}
        markdown={foldText}
        onRefolded={onRefolded}
        // List numbers hang into the bubble's padding; clipping at the text edge cut them off.
        className="-mx-3.5 px-3.5"
      >
        {replies ? (
          <div className="space-y-3">
            {occurrenceKeyed(replies, (reply) => reply.question).map(
              ([{ question, answer }, key]) => (
                <div key={key} className="space-y-1">
                  <blockquote
                    dir="auto"
                    data-native-chat-find-entry={messageId}
                    className="border-s-2 border-border ps-3 whitespace-pre-wrap wrap-anywhere text-muted-foreground"
                  >
                    {question}
                  </blockquote>
                  {renderText(answer, JSON.stringify([messageId, key]))}
                </div>
              )
            )}
          </div>
        ) : (
          <NativeChatTextAttachments
            content={content}
            hiddenCardPaths={imagePaths}
            structured={structuredAttachments}
            runtimeContext={runtimeContext}
            stagedScope={stagedScope}
            renderText={renderText}
          />
        )}
      </NativeChatUserMessageFold>
    </>
  )
}
