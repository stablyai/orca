import type { NativeChatComposerDraftImage } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { formatNativeChatFileReference } from '../../../../../../shared/native-chat/input/composer/agent-image-paste'
import type { StructuredAgentSessionAttachment } from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'

/** A launch that takes text only names each image's file under the prompt that points at it. */
export function promptWithImagePaths(
  prompt: string,
  images: readonly { path: string }[] | undefined
): string {
  return images?.length
    ? `${prompt}\n\n${images
        .map(({ path }, index) => `[Image #${index + 1}]: ${formatNativeChatFileReference(path)}`)
        .join('\n')}`
    : prompt
}

/** Draft images as a chat's send takes them. */
export function imageSendAttachments(
  images: readonly Pick<NativeChatComposerDraftImage, 'path' | 'connectionId'>[]
): StructuredAgentSessionAttachment[] {
  return images.map(({ path, connectionId }) => ({
    path,
    previewUri: '',
    ...(connectionId ? { connectionId } : {})
  }))
}
