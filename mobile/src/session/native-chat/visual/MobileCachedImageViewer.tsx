import { useEffect, useState } from 'react'
import { MobileImageViewer } from '../../../files/media/presentation/MobileImageViewer'
import { mobileLocalImageCache } from '../../../files/attachments/mobile-local-image-cache'
import { MobileImageViewerActions } from './MobileImageViewerActions'

/** Opens on the chip's thumbnail and swaps in the full image from the phone's cache once read. */
export function MobileCachedImageViewer({
  uri,
  label,
  cacheId,
  onClose
}: {
  uri: string
  label: string
  cacheId?: string
  onClose: () => void
}): React.JSX.Element {
  const [full, setFull] = useState<string | null>(null)
  useEffect(() => {
    if (!cacheId) {
      return
    }
    let live = true
    void mobileLocalImageCache.read(cacheId).then((read) => {
      if (live && read.status === 'ok') {
        setFull(`data:${read.mime};base64,${read.base64}`)
      }
    })
    return () => {
      live = false
    }
  }, [cacheId])
  return (
    <MobileImageViewer
      uri={full ?? uri}
      label={label}
      actions={MobileImageViewerActions}
      onClose={onClose}
    />
  )
}
