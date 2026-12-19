import { useContext, useMemo } from 'react'
import { filesystemPathToFileUri } from '../../../../../../../shared/file-links/file-uri-path'
import { resolveNativeChatFileLink } from '../../../links/actions/native-chat-file-link'
import type { NativeChatFileLinkContext } from '../../../links/actions/native-chat-file-link-context'
import { useNativeChatMediaHref } from '../use-native-chat-media-href'
import { NativeChatMarkdownImageOwnerContext } from '../native-chat-markdown-image-owner'
import { TRANSCRIPT_IMAGE_ACCESS } from '../transcript-image-source'
import type { NativeChatGalleryImage } from './native-chat-image-gallery-context'

export function useGalleryMarkdownSource(
  image: NativeChatGalleryImage,
  context: NativeChatFileLinkContext | null,
  open: boolean
) {
  const owner = useContext(NativeChatMarkdownImageOwnerContext)
  const runtime = owner?.runtimeContext ?? null
  const media = useNativeChatMediaHref({
    href: image.source.kind === 'markdown' ? image.source.href : undefined,
    runtimeContext: runtime,
    tabId: context?.sourceTabId,
    sessionId: owner?.sessionId,
    active: open,
    retryKey: 0,
    cwd: context?.pathBase
  })
  const { href, expectedEnvironmentPairingRevision } = media
  const resolved = useMemo((): NativeChatGalleryImage | null => {
    if (image.source.kind !== 'markdown') {
      return image
    }
    const target = resolveNativeChatFileLink(href, context)
    if (!runtime || !target) {
      return null
    }
    return {
      ...image,
      source: {
        kind: 'local',
        rawSrc: filesystemPathToFileUri(target.absolutePath),
        filePath: target.absolutePath,
        connectionId: runtime.connectionId,
        runtimeContext:
          expectedEnvironmentPairingRevision === undefined
            ? runtime
            : { ...runtime, expectedEnvironmentPairingRevision },
        access: TRANSCRIPT_IMAGE_ACCESS
      },
      actions: { href, isFile: true }
    }
  }, [image, href, context, runtime, expectedEnvironmentPairingRevision])
  return { image: resolved ?? image, failed: !resolved && !media.pending }
}
