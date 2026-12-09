import { basename } from 'node:path'
import { botFailureEnglish } from '../../../shared/bots/bot-failure-copy'
import { isAgentInlineImagePath } from '../../../shared/native-chat/input/composer/agent-inline-image-types'
import { copyLocalAttachmentToStore } from '../../bots/bot-attachment-images'
import { PATH_ACCESS_DENIED_MESSAGE } from '../../ipc/filesystem/access/filesystem-auth'
import type { ClipboardHandlerOptions } from './clipboard-ipc-handlers'

/** A local structured chat copies an image file in when it is attached, as it does a pasted picture,
 *  and with the checks a bot comment's send applies to it: the source (a tool's temporary cache) can
 *  be gone by Send. The path is first authorized as a file the user named (a drop or a pasted file),
 *  as the window's own read of it would be, so the copy reads nothing that read couldn't. The bytes
 *  come from the authorized path and keep the selected image's name: a link named `shot.png` to a
 *  file with no image extension is stored as `shot.png`, not handed back uncopied, including a link
 *  to a store upload whose stored name is not an image name (such as `blob`). Null for a path
 *  not named as an image or when the store can't start; throws when the path is refused. */
export async function copyImageToChatStore(
  filePath: unknown,
  {
    authorizeUserNamedFile,
    localChatAttachmentStore
  }: Pick<ClipboardHandlerOptions, 'authorizeUserNamedFile' | 'localChatAttachmentStore'>
): Promise<string | null> {
  if (typeof filePath !== 'string' || !isAgentInlineImagePath(filePath)) {
    return null
  }
  if (!authorizeUserNamedFile) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  const authorized = await authorizeUserNamedFile(filePath)
  const store = await localChatAttachmentStore?.().catch(() => null)
  if (!store) {
    return null
  }
  return copyLocalAttachmentToStore(
    store,
    authorized,
    (failure) => new Error(botFailureEnglish(failure)),
    { name: basename(filePath) }
  )
}
