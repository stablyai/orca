import { useContext, type ReactNode } from 'react'
import { useWslHostHold } from '@/runtime/hosts/wsl/use-wsl-host-hold'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { routeNativeChatHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { NativeChatStartHostToLoad } from '../../host-access/NativeChatStartHostToLoad'
import { NativeChatMarkdownImageOwnerContext } from './native-chat-markdown-image-owner'

/** A moved chat's image file waits for its WSL host; mounting it after the start reads it anew. */
export function NativeChatMovedImageGate({
  src,
  alt,
  children
}: {
  src: string | undefined
  alt: string | undefined
  children: ReactNode
}): ReactNode {
  const movedFiles = useContext(NativeChatMarkdownImageOwnerContext)?.movedFiles
  const hold = useWslHostHold(
    movedFiles ? runtimeTargetEnvironmentId(movedFiles.runtimeContext.target) : null
  )
  return hold && routeNativeChatHref(src).kind === 'file' ? (
    <NativeChatStartHostToLoad hold={hold} name={alt?.trim() || undefined} />
  ) : (
    children
  )
}
