import { nativeChatTextWithFileReferences } from '../../session/native-chat/composer/attachments/mobile-native-chat-file-attachment'
import { useMobileNativeChatDraftInputs } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { useMobileNativeChatFileAttachments } from '../../session/native-chat/composer/attachments/use-mobile-native-chat-file-attachments'

export function useBotItemCommentFiles(
  options: Parameters<typeof useMobileNativeChatFileAttachments>[0]
) {
  const files = useMobileNativeChatFileAttachments(options)
  const picking = useMobileNativeChatDraftInputs(options.scopeKey, 'pending') ?? 0
  return {
    ...files,
    uploading: picking > 0 || files.files.some((file) => !file.path),
    withReferences: (text: string) =>
      nativeChatTextWithFileReferences(
        text,
        files.files.flatMap(({ path }) => (path ? [{ path }] : []))
      )
  }
}
