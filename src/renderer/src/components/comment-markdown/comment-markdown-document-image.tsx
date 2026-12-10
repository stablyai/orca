import {
  allowPassiveRemoteMedia,
  isRemoteMediaUrl
} from '../../../../shared/privacy/privacy-policy'
import { useAppStore } from '@/store/index'
import React from 'react'
import { GitHubBodyImageUrlsContext } from './comment-markdown-github-image-urls'
import {
  AttachmentFallbackLink,
  GitHubUserAttachmentImage,
  isGitHubUserAttachmentUrl
} from './comment-markdown-github-attachment-media'
import { ExpandableMarkdownImage } from './MarkdownImageLightbox'
import type { CommentMarkdownLinkClickHandler } from './comment-markdown-element-renderers'

function handleMarkdownImageClick(
  event: React.MouseEvent<HTMLImageElement>,
  src: string | undefined,
  onLinkClick: CommentMarkdownLinkClickHandler | undefined
): void {
  if (!onLinkClick) {
    return
  }
  event.stopPropagation()
  onLinkClick(event, src)
}

export function DocumentMarkdownImage({
  alt,
  src,
  onLinkClick
}: {
  alt?: string
  src?: string
  onLinkClick?: CommentMarkdownLinkClickHandler
}): React.JSX.Element | null {
  const remoteMediaAllowed = useAppStore((s) => allowPassiveRemoteMedia(s.settings))
  const imageUrls = React.useContext(GitHubBodyImageUrlsContext)

  const mapped = Boolean(src && imageUrls?.[src])
  const [attachment, setAttachment] = React.useState({ src, mapped })
  // Images that need a GitHub session (e.g. private repo files) 404 here; offer a link instead.
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null)
  if (attachment.src !== src || (mapped && !attachment.mapped)) {
    setAttachment({ src, mapped })
  }
  if (src && !remoteMediaAllowed && isRemoteMediaUrl(src)) {
    return (
      <AttachmentFallbackLink href={src} onLinkClick={onLinkClick}>
        {alt?.trim() || src}
      </AttachmentFallbackLink>
    )
  }
  // Removing access data must not unmount an already-loaded attachment with the same identity.
  if (
    src &&
    (isGitHubUserAttachmentUrl(src) || mapped || (attachment.src === src && attachment.mapped))
  ) {
    return <GitHubUserAttachmentImage src={src} alt={alt} onLinkClick={onLinkClick} />
  }
  if (!src) {
    return alt ? <span>{alt}</span> : null
  }
  if (failedSrc === src) {
    return (
      <AttachmentFallbackLink href={src} onLinkClick={onLinkClick}>
        {alt?.trim() || src}
      </AttachmentFallbackLink>
    )
  }
  // Relative, data: and blob: links would open nothing, so only web URLs get the fallback.
  const onError = /^https?:\/\//i.test(src) ? (): void => setFailedSrc(src) : undefined
  // Show document screenshots in a viewport lightbox rather than constraining them to the drawer.
  if (onLinkClick) {
    const imageClassName = [
      'my-3 max-h-96 max-w-full rounded-md object-contain',
      'outline outline-1 outline-black/10 dark:outline-white/10',
      'cursor-pointer'
    ].join(' ')
    return (
      <img
        key={src}
        src={src}
        alt={alt ?? ''}
        className={imageClassName}
        onClick={(e) => handleMarkdownImageClick(e, src, onLinkClick)}
        onError={onError}
      />
    )
  }
  return (
    <ExpandableMarkdownImage
      key={src}
      src={src}
      alt={alt}
      className="max-h-96 max-w-full rounded-md object-contain outline outline-1 outline-black/10 dark:outline-white/10"
      onError={onError}
    />
  )
}
