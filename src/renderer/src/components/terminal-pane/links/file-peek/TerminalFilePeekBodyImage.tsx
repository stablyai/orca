import { useState } from 'react'
import { localImagePathToSrc } from '@/components/editor/document-images/local-image-src-path'
import { useLocalImageSrcResult } from '@/components/editor/document-images/useLocalImageSrc'
import { useTranslate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import { formatFileSize } from '#shared/text/format-bytes'
import type { TerminalFileContext } from '../../host-files/terminal-file-path-mapping'
import type { TerminalFilePeekContent } from './terminal-file-peek-content-types'
import { terminalFilePeekAccess } from './terminal-file-peek-target'

type ImageContent = Extract<TerminalFilePeekContent, { kind: 'image' }>

/** A thumbnail read through the owner-aware image cache. */
export function TerminalFilePeekBodyImage({
  content,
  fileContext,
  unreadableNotice
}: {
  content: ImageContent
  fileContext: TerminalFileContext
  unreadableNotice: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const { src, status } = useLocalImageSrcResult(
    localImagePathToSrc(content.path),
    content.path,
    fileContext.connectionId,
    fileContext,
    terminalFilePeekAccess(fileContext)
  )
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<{ src: string; width: number; height: number } | null>(null)
  const dimensions = loaded?.src === src ? loaded : null
  const caption = [
    dimensions ? `${dimensions.width} × ${dimensions.height}` : null,
    formatFileSize(content.sizeBytes)
  ]
    .filter(Boolean)
    .join(' · ')

  if (status === 'failed') {
    return <>{unreadableNotice}</>
  }
  if (src && failedSrc === src) {
    return (
      <p className="py-0.5 text-muted-foreground">
        {t('terminal.filePeek.imageUnavailable', "This image can't be shown.")}
      </p>
    )
  }
  return (
    <div>
      {src ? (
        <img
          src={src}
          alt={basename(content.path)}
          draggable={false}
          className="max-h-60 max-w-full rounded-sm border border-border object-contain"
          onLoad={(event) =>
            setLoaded({
              src,
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight
            })
          }
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <div className="h-24 rounded-sm bg-foreground/10 motion-safe:animate-pulse" />
      )}
      <p className="mt-1 text-2xs text-muted-foreground tabular-nums">{caption}</p>
    </div>
  )
}
