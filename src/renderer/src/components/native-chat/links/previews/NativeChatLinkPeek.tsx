import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatFileOpen } from '../actions/native-chat-link-click-context'
import type { NativeChatFileOpener } from '../actions/use-native-chat-file-link-click'
import {
  getTerminalFileContext,
  mapTerminalFilePath,
  terminalLinkWslDistro
} from '@/components/terminal-pane/host-files/terminal-file-path-mapping'
import { terminalFileSourceHost } from '@/components/terminal-pane/links/files/terminal-worktree-path-link'
import {
  getConnectionExecutionHostId,
  isUnresolvedOwnerHostId
} from '../../../../../../shared/execution-host/execution-host'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { PreviewLink, PreviewLinkBinding, type PreviewAnchor } from './PreviewLink'
import { NativeChatGitHubPeekBody, githubPeekTarget } from './NativeChatGitHubLinkPeek'
import { NativeChatWebPeekBody } from './NativeChatWebLinkPeek'
import { NativeChatLinkPeekContext } from './native-chat-link-peek-context'
import { previewableWebUrl } from './native-chat-web-link-preview'
import { CARD_OFFSET, sideWithRoom, WINDOW_MARGIN, type PeekSide } from './link-peek-side'
import { LinkPeekRetryContext, type LinkPeekRetryState } from './link-peek-retry-context'
import {
  NativeChatImagePeekFigure,
  NativeChatImagePeekLoader,
  useNativeChatImageLinkFile,
  type NativeChatImageLinkFile,
  type NativeChatImagePeekPicture
} from './NativeChatImageFilePeek'

/** Hover or focus a link to preview it: PRs and issues on its repo's GitHub host, what a web page says about itself, or an image file. */
export function NativeChatLinkPeek({
  href,
  githubFallback,
  githubFailedFallback,
  retryKey,
  side = 'top',
  imageShown = false,
  children
}: {
  href: string | undefined
  /** The linked image is already drawn in the message, so the card does not repeat it. */
  imageShown?: boolean
  /** Where the card opens; it flips when there is no room. 'left' means beside the link: left, else
   *  right, else below, whichever has room. */
  side?: 'top' | 'bottom' | 'left'
  /** What a GitHub card shows until its details arrive, and if they never do, in place of the web
   *  page preview or the failure line: for a caller that already knows the item. */
  githubFallback?: ReactNode
  /** What a GitHub card shows above its failure line if the lookup fails, instead of `githubFallback`:
   *  only what stays true, so a failed card never passes off a known state as current. */
  githubFailedFallback?: ReactNode
  /** A key that retries a failed GitHub lookup while the link has focus and its card is open: a
   *  card's Retry is out of Tab's reach, as everything in a hover card is. Shown beside Retry and
   *  announced with the failure. Lowercase. */
  retryKey?: string
  children: ReactNode
}): ReactNode {
  const imageFile = useNativeChatImageLinkFile(imageShown ? undefined : href)
  const peek = useContext(NativeChatLinkPeekContext)
  const opener = useNativeChatFileOpen()
  const filePath = useMemo(() => {
    const path = href && opener?.resolvePath(href)
    return path && opener
      ? mapTerminalFilePath(
          path,
          opener.worktreePath,
          terminalLinkWslDistro(undefined, opener.runtimeEnvironmentId)
        )
      : null
  }, [href, opener])
  const body = useMemo(() => {
    if (opener && filePath) {
      return <FileDestinationBody opener={opener} filePath={filePath} />
    }
    const { webPreviews } = peek
    const webUrl = webPreviews ? previewableWebUrl(href) : null
    const webBody = webUrl ? (
      <NativeChatWebPeekBody
        key={webUrl}
        url={webUrl}
        runtimeEnvironmentId={webPreviews?.runtimeEnvironmentId ?? null}
      />
    ) : null
    // With no chat repo on the link's host, as in a folder workspace, another repo on the chat's host
    // can still answer with its GitHub sign-in. A web page fetch can't read private repos.
    const github = href ? githubPeekTarget(peek, href) : null
    if (github) {
      const { source } = github
      return (
        <NativeChatGitHubPeekBody
          key={`${source.kind}:${source.kind === 'repo' ? source.repo.id : source.authorityKey}:${href}`}
          source={source}
          link={github.link}
          otherRepoFallback={githubFallback ?? (github.ownRepo ? undefined : webBody)}
          failedFallback={githubFailedFallback}
        />
      )
    }
    return webBody
  }, [filePath, githubFailedFallback, githubFallback, href, opener, peek])
  if (!body && !imageFile) {
    return children
  }
  return (
    <LinkPeekCard
      body={body}
      filePath={filePath}
      imageFile={imageFile}
      side={side}
      retryKey={retryKey}
    >
      {children}
    </LinkPeekCard>
  )
}

function visibleFilePath(path: string): ReactNode {
  const parts: ReactNode[] = []
  let start = 0
  for (const match of path.matchAll(/[\p{Cf}\p{Cc}]/gu)) {
    const value = match[0].codePointAt(0)
    if (value === undefined) {
      continue
    }
    const codePoint = `U+${value.toString(16).toUpperCase().padStart(4, '0')}`
    parts.push(
      path.slice(start, match.index),
      <span key={match.index} className="rounded-sm bg-muted px-1 font-semibold">
        {codePoint}
      </span>
    )
    start = match.index + match[0].length
  }
  return start === 0 ? path : [...parts, path.slice(start)]
}

function FileDestinationBody({
  opener,
  filePath
}: {
  opener: NativeChatFileOpener
  filePath: string
}) {
  const { worktreeId, worktreePath, runtimeEnvironmentId } = opener
  const t = useTranslate()
  // The host label can change when a share changes owners without an app store update.
  useSharedBotHosts()
  const host = useAppStoreFields(
    [
      'settings',
      'runtimeEnvironments',
      'runtimeStatusByEnvironmentId',
      'sshTargetLabels',
      'removedSshTargetLabels',
      'sshStateByEnvironment',
      'repos',
      'worktreesByRepo',
      'detectedWorktreesByRepo',
      'folderWorkspaces',
      'projectGroups',
      'restoredRuntimeHostIdByWorkspaceSessionKey',
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'runtimeEnvironmentCatalogHydrated',
      'removedRuntimeEnvironmentIds'
    ],
    (state) => {
      const context = getTerminalFileContext(worktreeId, worktreePath, runtimeEnvironmentId)
      const id =
        terminalFileSourceHost(state, context) ?? getConnectionExecutionHostId(context.connectionId)
      return context.sourceHostResolved && !isUnresolvedOwnerHostId(id)
        ? selectExecutionHostDisplayLabel(state, id, { sshEnvironmentId: runtimeEnvironmentId, t })
        : null
    }
  )
  return (
    <div className="flex flex-col gap-1.5">
      {host ? <span className="text-xs text-muted-foreground">{host}</span> : null}
      <code dir="ltr" className="text-xs whitespace-break-spaces [overflow-wrap:anywhere]">
        {visibleFilePath(filePath)}
      </code>
    </div>
  )
}

function LinkPeekCard({
  body,
  filePath,
  imageFile,
  side,
  retryKey,
  children
}: {
  body: ReactNode
  filePath: string | null
  imageFile: NativeChatImageLinkFile | null
  side: 'top' | 'bottom' | 'left'
  retryKey: string | undefined
  children: ReactNode
}): ReactNode {
  const t = useTranslate()
  // Keep Radix mounted after first use so it can finish closing and handle re-entry.
  const [mounted, setMounted] = useState(false)
  const [open, setOpen] = useState(false)
  const [placed, setPlaced] = useState<PeekSide>(side)
  const trigger = useRef<PreviewAnchor>(null)
  const lookup = useRef<LinkPeekRetryState>({ status: 'idle' })
  const retryKeyHeld = useRef(false)
  const [failed, setFailed] = useState(false)
  const [picture, setPicture] = useState<NativeChatImagePeekPicture>()
  // An image link has no card until its picture is ready.
  const content =
    imageFile && picture ? (
      <>
        <NativeChatImagePeekFigure picture={picture} />
        {body}
      </>
    ) : (
      body
    )
  const retryContext = useMemo(
    () =>
      retryKey
        ? {
            key: retryKey,
            report: (next: LinkPeekRetryState) => {
              lookup.current = next
              setFailed(next.status === 'failed')
            }
          }
        : null,
    [retryKey]
  )
  // A window resized under an open card can leave the side it opened on without room.
  useEffect(() => {
    if (!open || side !== 'left') {
      return
    }
    let frame = 0
    const place = () => {
      cancelAnimationFrame(frame)
      // After the popover holding the link has moved with the window.
      frame = requestAnimationFrame(() =>
        setPlaced(sideWithRoom(side, trigger.current?.node ?? null))
      )
    }
    window.addEventListener('resize', place)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', place)
    }
  }, [open, side])
  const pendingOpen = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cancelPendingOpen = () => clearTimeout(pendingOpen.current)
  useEffect(() => () => clearTimeout(pendingOpen.current), [])
  const scheduleOpen = () => {
    cancelPendingOpen()
    pendingOpen.current = setTimeout(() => {
      setPlaced(sideWithRoom(side, trigger.current?.node ?? null))
      setPicture(undefined)
      setMounted(true)
      setOpen(true)
    }, 350)
  }
  const dismiss = () => {
    cancelPendingOpen()
    setOpen(false)
  }
  // Leaving before there is a card to leave: Radix only closes what it has opened.
  const abandon = () => {
    cancelPendingOpen()
    if (!content) {
      setOpen(false)
    }
  }
  const handlers = {
    onPointerEnter: (event: React.PointerEvent) => {
      if (!open) {
        event.preventDefault()
        if (event.pointerType !== 'touch' && event.buttons === 0) {
          scheduleOpen()
        }
      }
    },
    onPointerLeave: abandon,
    onPointerDown: dismiss,
    onContextMenu: dismiss,
    onFocus: (event: React.FocusEvent) => {
      const keyboardFocus =
        event.target instanceof Element && event.target.matches(':focus-visible')
      if (!open || !keyboardFocus) {
        event.preventDefault()
      }
      if (!open && keyboardFocus) {
        scheduleOpen()
      }
    },
    onBlur: () => {
      retryKeyHeld.current = false
      abandon()
    }
  }
  return (
    <>
      {/* A click opens the link (or its action popover); the peek must not sit on top of it. */}
      <PreviewLink
        target={trigger}
        initial={handlers}
        onClickCapture={dismiss}
        onAuxClickCapture={(event) => {
          if (event.button === 1) {
            dismiss()
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            abandon()
          }
          const state = lookup.current
          if (
            !retryKey ||
            event.key.toLowerCase() !== retryKey ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey
          ) {
            return
          }
          // A press the card took stays the card's through its last repeat, even once the retry
          // has answered; otherwise the repeats would type into the item's draft.
          const held = retryKeyHeld.current && event.repeat
          if (state.status === 'idle' && !held) {
            return
          }
          // The key is the card's while it has failed or is retrying: it must not reach the page
          // (the item pane types it into its draft). A held key retries once, not on every repeat.
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) {
            retryKeyHeld.current = true
          }
          if (state.status === 'failed' && !event.repeat) {
            state.retry()
          }
        }}
        onKeyUp={(event) => {
          if (retryKey && event.key.toLowerCase() === retryKey) {
            retryKeyHeld.current = false
          }
        }}
      >
        {children}
        {filePath ? (
          <span className="sr-only" aria-live="polite" aria-atomic="true">
            {open ? visibleFilePath(filePath) : null}
          </span>
        ) : null}
        {retryKey ? (
          <span className="sr-only" aria-live="polite">
            {failed
              ? t(
                  'components.native-chat.githubPeek.retryKeyHint',
                  'Preview unavailable. Press {{key}} to retry.',
                  { key: retryKey.toUpperCase() }
                )
              : ''}
          </span>
        ) : null}
      </PreviewLink>
      {mounted ? (
        <HoverCard
          open={open && Boolean(content)}
          onOpenChange={(next) => {
            // Only our cancelable intent may open; Radix retains closing and card traversal.
            if (!next && open) {
              dismiss()
            }
          }}
          openDelay={0}
          closeDelay={120}
        >
          <HoverCardTrigger asChild {...handlers}>
            <PreviewLinkBinding target={trigger} />
          </HoverCardTrigger>
          {open && imageFile ? (
            <NativeChatImagePeekLoader
              file={imageFile}
              onLoad={setPicture}
              onUnavailable={() => {
                setPicture(undefined)
                // Left open with nothing to show, the card would come back unasked with the file.
                if (!body) {
                  setOpen(false)
                }
              }}
            />
          ) : null}
          {/* Leave a margin at the largest zoom and scroll anything that doesn't fit. */}
          <HoverCardContent
            side={placed}
            align="start"
            sideOffset={CARD_OFFSET}
            collisionPadding={WINDOW_MARGIN}
            className={cn(
              'flex max-h-(--radix-hover-card-content-available-height) w-96 max-w-[calc(100vw-1rem)] flex-col',
              imageFile && 'w-fit max-w-[min(24rem,calc(100vw-1rem))]'
            )}
          >
            <div className="scrollbar-sleek min-h-0 overflow-y-auto">
              <LinkPeekRetryContext value={retryContext}>{content}</LinkPeekRetryContext>
            </div>
          </HoverCardContent>
        </HoverCard>
      ) : null}
    </>
  )
}
