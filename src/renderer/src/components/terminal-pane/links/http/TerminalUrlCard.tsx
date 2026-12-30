import type { PaneLinkTooltip } from '@/lib/pane-manager/terminal-links/pane-link-tooltip'
import { useContext, useEffect, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import {
  NativeChatLinkPeekContext,
  NativeChatLinkPeekProvider
} from '@/components/native-chat/links/previews/native-chat-link-peek-context'
import { prefetchLinkPeek } from '@/components/native-chat/links/previews/link-hover-prefetch'
import { previewableWebUrl } from '@/components/native-chat/links/previews/native-chat-web-link-preview'
import { useUrlPeekBody } from '@/components/native-chat/links/previews/use-url-peek-body'
import { CARD_OFFSET, WINDOW_MARGIN } from '@/components/native-chat/links/previews/link-peek-side'
import { parseGitHubIssueOrPRLink } from '../../../../../../shared/github/repositories/links'
import type {
  TerminalUrlPreview,
  TerminalUrlTarget
} from '@/lib/pane-manager/terminal-links/terminal-url-hover'

export default function TerminalUrlCard({
  preview,
  linkTooltip,
  worktreeId
}: {
  /** Only a target until the hover has lasted long enough to open the card. */
  preview: TerminalUrlTarget | TerminalUrlPreview
  linkTooltip: PaneLinkTooltip
  worktreeId: string
}): React.ReactNode {
  // GitHub parsing drops credentials, so check the original destination before routing.
  if (!previewableWebUrl(preview.href)) {
    return null
  }
  // Only GitHub-shaped URLs need the workspace's repo and remotes.
  const github = parseGitHubIssueOrPRLink(preview.href)
  return (
    <NativeChatLinkPeekProvider
      hostId={preview.hostId}
      fileLinkContext={{
        worktreeId: github ? worktreeId : undefined,
        runtimeEnvironmentId: preview.runtimeEnvironmentId
      }}
    >
      {'contentRef' in preview ? (
        <Card preview={preview} linkTooltip={linkTooltip} />
      ) : (
        <Prefetch href={preview.href} />
      )}
    </NativeChatLinkPeekProvider>
  )
}

function Prefetch({ href }: { href: string }): null {
  const peek = useContext(NativeChatLinkPeekContext)
  useEffect(() => prefetchLinkPeek(peek, href, { routing: 'known' }), [peek, href])
  return null
}

function Card({
  preview,
  linkTooltip
}: {
  preview: TerminalUrlPreview
  linkTooltip: PaneLinkTooltip
}): React.ReactNode {
  const { left, top, height, href, contentRef } = preview
  const body = useUrlPeekBody(href, { githubRouting: 'known' })
  const hasBody = Boolean(body)
  useLayoutEffect(() => (hasBody ? linkTooltip.cover() : undefined), [hasBody, linkTooltip])
  if (!body) {
    return null
  }
  return (
    <HoverCard
      open
      onOpenChange={(open) => {
        if (!open) {
          preview.dismiss()
        }
      }}
      closeDelay={120}
    >
      {createPortal(
        <HoverCardTrigger asChild>
          <span aria-hidden className="pointer-events-none fixed" style={{ left, top, height }} />
        </HoverCardTrigger>,
        document.body
      )}
      <HoverCardContent
        side={top + height / 2 < window.innerHeight / 2 ? 'bottom' : 'top'}
        sideOffset={CARD_OFFSET}
        collisionPadding={WINDOW_MARGIN}
        onPointerEnter={preview.keepOpen}
        onPointerLeave={(event) => {
          if (event.currentTarget.querySelector(':focus-visible')) {
            event.preventDefault()
          }
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            preview.dismiss()
          }
        }}
        className="flex max-h-(--radix-hover-card-content-available-height) w-96 max-w-[calc(100vw-1rem)] flex-col"
      >
        <div
          ref={contentRef}
          role="region"
          aria-label={href}
          tabIndex={-1}
          className="scrollbar-sleek -m-4 min-h-0 overflow-y-auto rounded-md p-4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
          onClickCapture={(event) => {
            // Retry disappears on success. Keep keyboard focus on the result.
            if (event.detail === 0) {
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
        >
          {body}
        </div>
      </HoverCardContent>
    </HoverCard>
  )
}
