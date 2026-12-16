import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, ExternalLink, Image as ImageIcon } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  approveRemoteChatImageUrl,
  isApprovedRemoteChatImageUrl,
  type RemoteChatImageUrl
} from '../../../../../../shared/native-chat/media/remote-chat-image-url'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import { openUnhandledJiraIssueAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { NativeChatMarkdownImageLinkContext } from './native-chat-markdown-image-link-context'

export function NativeChatRemoteImageGate({
  remote,
  alt,
  renderLoaded,
  onLoad
}: {
  remote: RemoteChatImageUrl
  alt?: string
  renderLoaded: () => ReactNode
  onLoad?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const onLinkClick = useNativeChatLinkClick()
  const insideLink = useContext(NativeChatMarkdownImageLinkContext) !== undefined
  const [loadedUrl, setLoadedUrl] = useState<string | null>(() =>
    remote.kind === 'https' && isApprovedRemoteChatImageUrl(remote.url) ? remote.url : null
  )
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) {
        clearTimeout(copyTimer.current)
      }
    }
  }, [])

  if (
    remote.kind === 'https' &&
    (loadedUrl === remote.url || isApprovedRemoteChatImageUrl(remote.url))
  ) {
    return <>{renderLoaded()}</>
  }

  const trimmedAlt = alt?.trim() ?? ''
  const stopWrapperLink = (event: React.MouseEvent): void => {
    if (insideLink) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const handleLoad = (event: React.MouseEvent): void => {
    stopWrapperLink(event)
    approveRemoteChatImageUrl(remote.url)
    setLoadedUrl(remote.url)
    onLoad?.()
  }

  const handleOpenExternal = (event: React.MouseEvent<HTMLAnchorElement>): void => {
    if (insideLink) {
      event.stopPropagation()
    }
    if (onLinkClick) {
      onLinkClick(event, remote.url, true)
    }
    openUnhandledJiraIssueAnchor(event, event.currentTarget, true)
  }

  const handleCopy = (event: React.MouseEvent): void => {
    stopWrapperLink(event)
    void window.api.ui
      .writeClipboardText(remote.url)
      .then(() => {
        setCopied(true)
        if (copyTimer.current !== null) {
          clearTimeout(copyTimer.current)
        }
        copyTimer.current = setTimeout(() => {
          setCopied(false)
          copyTimer.current = null
        }, 1500)
      })
      .catch(() => {})
  }

  const copyLabel = copied
    ? t('components.native-chat.media.remoteImageCopied', 'Copied URL')
    : t('components.native-chat.media.copyRemoteImageUrl', 'Copy image URL')

  return (
    <span
      data-native-chat-remote-image-gate=""
      data-remote-image-protocol={remote.kind}
      className="my-1.5 inline-flex max-w-full flex-wrap items-center gap-2 rounded-md border border-border bg-chat-canvas px-2.5 py-1.5 text-xs text-chat-foreground-faint"
    >
      <ImageIcon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="flex min-w-0 items-center gap-1.5">
        {trimmedAlt ? (
          <span className="max-w-56 truncate text-chat-foreground">{trimmedAlt}</span>
        ) : null}
        <span className="truncate font-mono text-2xs text-chat-foreground-faint">
          {remote.displayHost}
        </span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1">
        {remote.kind === 'https' ? (
          <button
            type="button"
            onClick={handleLoad}
            className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs font-medium text-chat-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('components.native-chat.media.loadRemoteImage', 'Load image')}
          </button>
        ) : (
          <a
            href={remote.url}
            target="_blank"
            rel="noreferrer"
            onClick={handleOpenExternal}
            onAuxClick={(event) => openUnhandledJiraIssueAnchor(event, event.currentTarget, true)}
            className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs font-medium text-chat-foreground no-underline transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
            {t('components.native-chat.media.openRemoteImageInBrowser', 'Open in browser')}
          </a>
        )}
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copyLabel}
          title={copyLabel}
          className="inline-flex size-6 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {copied ? (
            <Check className="size-3.5" aria-hidden="true" />
          ) : (
            <Copy className="size-3.5" aria-hidden="true" />
          )}
        </button>
      </span>
    </span>
  )
}
