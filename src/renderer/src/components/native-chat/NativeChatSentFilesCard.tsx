import {
  botSentFileKinds,
  type BotSentFiles
} from '../../../../shared/bots/connectors/bot-sent-files'
import { nativeChatFileType } from '../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { formatNativeChatFileReference } from '../../../../shared/native-chat/input/composer/agent-image-paste'
import type { RuntimeFileOperationArgs } from '../../runtime/files/runtime-file-client-types'
import { NativeChatFileCard } from './files/NativeChatFileCard'
import { NativeChatMarkdown } from './markdown/NativeChatMarkdown'
import { NativeChatImageAttachments } from './media/images/NativeChatImageAttachments'
import { NativeChatTextAttachments } from './media/text/NativeChatTextAttachments'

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
      {files.map(({ name, path }, index) =>
        path ? (
          <NativeChatTextAttachments
            key={path}
            content={formatNativeChatFileReference(path)}
            structured
            runtimeContext={runtimeContext}
            renderText={() => null}
          />
        ) : (
          <NativeChatFileCard
            key={`${index}:${name}`}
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
