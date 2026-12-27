import { botSentFileKinds, type BotSentFiles } from '#shared/bots/connectors/bot-sent-files'
import { nativeChatFileType } from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import type { RuntimeFileOperationArgs } from '../../runtime/files/runtime-file-client-types'
import { NativeChatFileCard } from './files/NativeChatFileCard'
import { NativeChatMarkdown } from './markdown/NativeChatMarkdown'
import { NativeChatImageAttachments } from './media/images/NativeChatImageAttachments'
import { NativeChatAttachmentButton } from './media/text/NativeChatTextAttachments'

/** What a bot sent to its chat app mid-turn: its words, then the files as cards. */
export function NativeChatSentFilesCard({
  sent,
  runtimeContext
}: {
  sent: BotSentFiles
  runtimeContext?: RuntimeFileOperationArgs | null
}): React.JSX.Element {
  const { images, files } = botSentFileKinds(sent)
  return (
    <div className="flex flex-col items-start gap-2 text-sm leading-relaxed text-chat-foreground">
      {sent.words ? (
        <NativeChatMarkdown content={sent.words} variant="document" className="text-sm" />
      ) : null}
      {images.length > 0 ? (
        <NativeChatImageAttachments blocks={images} runtimeContext={runtimeContext} enablePreview />
      ) : null}
      {files.map(({ key, name, path }) =>
        path ? (
          <NativeChatAttachmentButton
            key={key}
            path={path}
            sentName={name}
            runtimeContext={runtimeContext}
          />
        ) : (
          <NativeChatFileCard
            key={key}
            variant="card"
            path={name}
            name={name}
            meta={nativeChatFileType(name)}
            action={null}
          />
        )
      )}
    </div>
  )
}
