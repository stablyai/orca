import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatTextBlock } from '../../../../../shared/native-chat/native-chat-types'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../markdown/code/NativeChatCodeBlock'
import { NATIVE_CHAT_SUBAGENT_FAILURE_PRESENTATION } from './native-chat-subagent-ending'

/** A subagent's last word in its sheet: its reply as plain prose, or its error under "Failed". */
export function NativeChatSubagentEndingRow({
  block,
  messageId
}: {
  block: NativeChatTextBlock
  messageId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const failed = block.presentation === NATIVE_CHAT_SUBAGENT_FAILURE_PRESENTATION
  return (
    <section>
      <h3 className={failed ? 'mb-0.5 font-sans text-xs text-destructive' : 'sr-only'}>
        {failed
          ? t('components.native-chat.subagents.stateHeading.failed', 'Failed')
          : t('components.native-chat.subagents.result', 'Result')}
      </h3>
      <NativeChatMarkdown
        rowKey={messageId === undefined ? undefined : `subagent-ending:${messageId}`}
        content={block.text}
        variant="document"
        renderCodeBlock={NativeChatCodeBlock}
        className="text-sm text-chat-foreground"
        linkifyFilePaths
      />
    </section>
  )
}
