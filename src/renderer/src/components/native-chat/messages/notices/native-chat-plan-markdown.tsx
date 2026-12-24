import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'

export function planMarkdown(content: string, rowKey?: string): React.JSX.Element {
  return (
    <NativeChatMarkdown
      rowKey={rowKey}
      content={content}
      variant="document"
      renderCodeBlock={NativeChatCodeBlock}
      className="text-sm text-chat-foreground"
      linkifyFilePaths
    />
  )
}
