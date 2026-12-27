// The words of something the person said in the chat: their prompts, and their comments on items.
import { useMemo } from 'react'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { NativeChatImageAttachments } from '../../media/images/NativeChatImageAttachments'
import { NativeChatTextAttachments } from '../../media/text/NativeChatTextAttachments'
import { NativeChatUserMessageFold } from './NativeChatUserMessageFold'
import { nativeChatAttachmentPaths } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { isAgentInlineImagePath } from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'

// Path detection on a huge paste would cost a visible pause on every render.
const MAX_PATH_LINK_TEXT_LENGTH = 16_000

export function NativeChatUserMessageBody({
  messageId,
  markdown,
  drawnMarkdown,
  structuredAttachments = false,
  runtimeContext,
  stagedScope,
  onRefolded
}: {
  messageId: string
  markdown: string
  /** A Slack message's drawn form; copy and folding keep `markdown`. */
  drawnMarkdown?: string
  structuredAttachments?: boolean
  runtimeContext?: RuntimeFileOperationArgs | null
  stagedScope?: string | null
  onRefolded?: () => void
}): React.JSX.Element {
  const content = drawnMarkdown ?? markdown
  // A launch prompt is text only, so its images arrive as `@` paths.
  const drawsImages = structuredAttachments && runtimeContext !== undefined
  const images = useMemo(
    () =>
      drawsImages
        ? nativeChatAttachmentPaths(content)
            .filter(isAgentInlineImagePath)
            .map((path) => ({ type: 'image-ref' as const, path }))
        : [],
    [content, drawsImages]
  )
  return (
    <>
      <NativeChatImageAttachments
        blocks={images}
        runtimeContext={runtimeContext}
        stagedScope={stagedScope}
      />
      <NativeChatUserMessageFold
        messageId={messageId}
        markdown={markdown}
        onRefolded={onRefolded}
        // List numbers hang into the bubble's padding; clipping at the text edge cut them off.
        className="-mx-3.5 px-3.5"
      >
        <NativeChatTextAttachments
          content={content}
          hidesCard={drawsImages ? isAgentInlineImagePath : undefined}
          structured={structuredAttachments}
          runtimeContext={runtimeContext}
          stagedScope={stagedScope}
          renderText={(text) => (
            <NativeChatMarkdown
              rowKey={messageId}
              data-native-chat-find-entry={messageId}
              content={text}
              variant="document"
              slackMentions={drawnMarkdown !== undefined}
              className="text-sm"
              renderCodeBlock={NativeChatCodeBlock}
              linkifyFilePaths={text.length <= MAX_PATH_LINK_TEXT_LENGTH}
            />
          )}
        />
      </NativeChatUserMessageFold>
    </>
  )
}
