import React, { useCallback, useRef, useState } from 'react'
import {
  Bot,
  Check,
  Copy,
  ExternalLink,
  MoreHorizontal,
  LoaderCircle,
  Pencil,
  Sparkles,
  Trash
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { isReviewThreadResolutionInFlight } from '@/store/github/review-threads/review-thread-resolution-in-flight'
import { basename } from '@/lib/path'
import { isBotPRComment } from '../../../../../../shared/source-control/review-comments/pr-comment-audience'
import { setPRBotAuthorOverride } from '@/lib/source-control/review/pr-bot-author-overrides'
import { normalizePRCommentAuthorLogin } from '../../../../../../shared/source-control/review-comments/pr-bot-author-overrides'
import type { PRComment } from '../../../../../../shared/github/comments/comment-types'
import type { PRCommentGroupActionState } from '@/lib/source-control/review/comments/pr-comment-action-state'
import type { PRCommentPresentationClasses } from './pr-comment-presentation'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'

export function CopyButton({
  text,
  title: titleOverride,
  ariaLabel,
  copiedLabel,
  disabled = false
}: {
  text: string
  title?: string
  ariaLabel?: string
  copiedLabel?: string
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const title =
    titleOverride ??
    t('auto.components.right.sidebar.checks.panel.content.copyComment', 'Copy comment')
  const [copied, setCopied] = useState(false)
  const copiedResetTimerRef = useRef<number | null>(null)
  // Clipboard IPC may settle after unmount; do not start a reset timer then.
  const isMountedRef = useRef(false)

  const clearCopiedResetTimer = useCallback((): void => {
    if (copiedResetTimerRef.current !== null) {
      window.clearTimeout(copiedResetTimerRef.current)
      copiedResetTimerRef.current = null
    }
  }, [])

  const setCopyButtonRef = useCallback(
    (node: HTMLButtonElement | null) => {
      isMountedRef.current = node !== null
      if (node === null) {
        clearCopiedResetTimer()
      }
    },
    [clearCopiedResetTimer]
  )

  const handleCopy = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      void copyClipboardText({
        text,
        failureMessage: t('auto.components.editor.CheckRunCopyButton.failed', "Couldn't copy")
      }).then((wasCopied) => {
        if (!wasCopied || !isMountedRef.current) {
          return
        }
        clearCopiedResetTimer()
        setCopied(true)
        copiedResetTimerRef.current = window.setTimeout(() => {
          copiedResetTimerRef.current = null
          setCopied(false)
        }, 1500)
      })
    },
    [clearCopiedResetTimer, t, text]
  )

  const idleLabel = ariaLabel ?? title
  const announcedLabel = copied && copiedLabel ? copiedLabel : idleLabel

  return (
    <button
      type="button"
      ref={setCopyButtonRef}
      className="p-1 rounded hover:bg-accent text-muted-foreground/40 hover:text-foreground transition-colors shrink-0 disabled:cursor-not-allowed disabled:opacity-40"
      aria-label={announcedLabel}
      title={title}
      disabled={disabled}
      onClick={handleCopy}
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
    </button>
  )
}

export function CopyAllButton({
  text,
  disabled
}: {
  text: string
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const copyAllLabel = t(
    'auto.components.right.sidebar.checks.panel.content.097012c048',
    'Copy all'
  )
  const copiedLabel = t(
    'auto.components.right.sidebar.checks.panel.content.1e53e45072',
    'Copied'
  )
  return (
    <CopyButton
      text={text}
      title={copyAllLabel}
      ariaLabel={copyAllLabel}
      copiedLabel={copiedLabel}
      disabled={disabled}
    />
  )
}

export function ResolveButton({
  threadId,
  isResolved,
  onResolve
}: {
  threadId: string
  isResolved: boolean
  onResolve: (threadId: string, resolve: boolean) => boolean | Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [loading, setLoading] = useState(false)
  // Why: the optimistic move remounts this button in the other section, losing local loading state.
  const inFlight = useAppStore((s) => isReviewThreadResolutionInFlight(s, threadId))
  const loadingResetTimerRef = useRef<number | null>(null)

  const clearLoadingResetTimer = useCallback((): void => {
    if (loadingResetTimerRef.current !== null) {
      window.clearTimeout(loadingResetTimerRef.current)
      loadingResetTimerRef.current = null
    }
  }, [])

  const setResolveButtonRootRef = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node === null) {
        clearLoadingResetTimer()
      }
    },
    [clearLoadingResetTimer]
  )

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      clearLoadingResetTimer()
      setLoading(true)
      void Promise.resolve(onResolve(threadId, !isResolved)).finally(() => setLoading(false))
    },
    [clearLoadingResetTimer, threadId, isResolved, onResolve]
  )

  return (
    <span ref={setResolveButtonRootRef} className="contents">
      {loading || inFlight ? (
        <LoaderCircle className="size-3 animate-spin text-muted-foreground shrink-0" />
      ) : (
        <button
          className="text-[10px] px-1.5 py-0.5 rounded transition-colors shrink-0 text-muted-foreground hover:text-foreground hover:bg-accent"
          onClick={handleClick}
        >
          {isResolved
            ? t('auto.components.right.sidebar.checks.panel.content.365254cc1b', 'Unresolve')
            : t('auto.components.right.sidebar.checks.panel.content.0c96cd25e5', 'Resolve')}
        </button>
      )}
    </span>
  )
}

export function formatLineRange(comment: PRComment): string | null {
  if (!comment.line) {
    return null
  }
  if (comment.startLine && comment.startLine !== comment.line) {
    return `L${comment.startLine}-L${comment.line}`
  }
  return `L${comment.line}`
}

export function CommentLocationLabel({
  comment,
  className,
  onOpenLocation
}: {
  comment: PRComment
  className: string
  onOpenLocation?: (path: string, line?: number) => void
}): React.JSX.Element | null {
  const { path } = comment
  if (!path) {
    return null
  }
  const lineRange = formatLineRange(comment)
  const label = `${basename(path)}${lineRange ? `:${lineRange}` : ''}`
  if (!onOpenLocation) {
    return (
      <span className={className} title={path}>
        {label}
      </span>
    )
  }
  return (
    <button
      type="button"
      className={cn(
        className,
        'cursor-pointer rounded text-left hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50'
      )}
      title={path}
      onClick={(event) => {
        event.stopPropagation()
        // LEFT threads count old-file lines, so there is no line to jump to in the working copy.
        onOpenLocation(
          path,
          comment.side === 'LEFT' ? undefined : (comment.startLine ?? comment.line)
        )
      }}
    >
      {label}
    </button>
  )
}

export function CommentMoreMenu({
  comment,
  botAuthorOverrides,
  onStartEdit,
  onDelete,
  onQueueForAgent
}: {
  comment: PRComment
  botAuthorOverrides: ReadonlySet<string>
  onStartEdit?: () => void
  onDelete?: () => void | Promise<void>
  onQueueForAgent?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const authorLogin = normalizePRCommentAuthorLogin(comment.author)
  const isOverriddenBot = authorLogin.length > 0 && botAuthorOverrides.has(authorLogin)
  // Offer the bot override only for authors heuristics miss or users already overrode.
  const hasMarkAsBot = authorLogin.length > 0 && (isOverriddenBot || !isBotPRComment(comment))
  const hasGoToComment = Boolean(comment.url)
  const hasEdit = Boolean(onStartEdit)
  const hasDelete = Boolean(onDelete)
  const hasQueue = Boolean(onQueueForAgent)
  if (!hasGoToComment && !hasEdit && !hasDelete && !hasQueue && !hasMarkAsBot) {
    return null
  }

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="shrink-0 rounded p-1 text-muted-foreground/40 transition-colors hover:bg-accent hover:text-foreground"
          aria-label={t(
            'auto.components.right.sidebar.checks.panel.content.74c6885b8a',
            'More comment actions'
          )}
          title={t('auto.components.right.sidebar.checks.panel.content.1abb17aac9', 'More')}
          onClick={(event) => event.stopPropagation()}
        >
          <MoreHorizontal className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={4}>
        {hasQueue ? (
          <DropdownMenuItem onSelect={() => onQueueForAgent?.()}>
            <Sparkles />
            {t('auto.components.right.sidebar.checks.panel.content.f8a2c91d04', 'Queue for agent')}
          </DropdownMenuItem>
        ) : null}
        {hasQueue && (hasGoToComment || hasEdit || hasDelete) ? <DropdownMenuSeparator /> : null}
        {hasGoToComment && (
          <DropdownMenuItem onSelect={() => openAppHttpLink(comment.url)}>
            <ExternalLink />
            {t('auto.components.right.sidebar.checks.panel.content.d3923d18fe', 'Go to comment')}
          </DropdownMenuItem>
        )}
        {hasGoToComment && (hasEdit || hasDelete) ? <DropdownMenuSeparator /> : null}
        {hasEdit ? (
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault()
              onStartEdit?.()
            }}
          >
            <Pencil />
            {t('auto.components.right.sidebar.checks.panel.content.03ca88f623', 'Edit')}
          </DropdownMenuItem>
        ) : null}
        {hasDelete ? (
          <DropdownMenuItem variant="destructive" onSelect={() => void onDelete?.()}>
            <Trash />
            {t('auto.components.right.sidebar.checks.panel.content.6cc6eace26', 'Delete')}
          </DropdownMenuItem>
        ) : null}
        {hasMarkAsBot ? (
          <>
            {(hasQueue || hasGoToComment || hasEdit || hasDelete) && <DropdownMenuSeparator />}
            <DropdownMenuItem
              onSelect={() => setPRBotAuthorOverride(comment.author, !isOverriddenBot)}
            >
              <Bot />
              {isOverriddenBot
                ? t(
                    'auto.components.right.sidebar.checks.panel.content.b3195cba33',
                    'Unmark author as bot'
                  )
                : t(
                    'auto.components.right.sidebar.checks.panel.content.f588b46a6c',
                    'Mark author as bot'
                  )}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function buildCopyText(comment: PRComment): string {
  if (!comment.path) {
    return comment.body
  }
  const lineRange = formatLineRange(comment)
  const location = lineRange ? `${comment.path}:${lineRange}` : comment.path
  return `File: ${location}\n\n${comment.body}`
}

/** Build paste-ready context while preserving the current comment filter. */
export function buildCopyAllCommentsText(comments: PRComment[]): string {
  return comments
    .map((comment) => {
      const lineRange = formatLineRange(comment)
      const location = comment.path
        ? lineRange
          ? `${comment.path}:${lineRange}`
          : comment.path
        : 'PR conversation'
      const source = comment.url ? `Source: ${comment.url}` : null
      return [`Author: ${comment.author}`, `Context: ${location}`, source, '', comment.body]
        .filter((line): line is string => line !== null)
        .join('\n')
    })
    .join('\n\n---\n\n')
}

export function QueueForAgentButton({
  className,
  onQueueForAgent
}: {
  className?: string
  onQueueForAgent: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t(
    'auto.components.right.sidebar.checks.panel.content.f8a2c91d04',
    'Queue for agent'
  )
  return (
    <button
      type="button"
      className={cn(
        'inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-[background-color,color,opacity] hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        className
      )}
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation()
        onQueueForAgent()
      }}
    >
      <Sparkles className="size-3 shrink-0" />
      {t('auto.components.right.sidebar.checks.panel.content.a7f0c7e8d1', 'Queue')}
    </button>
  )
}

export function PRCommentActionBadge({
  actionState,
  isQueued,
  presentation
}: {
  actionState: PRCommentGroupActionState
  isQueued: boolean
  presentation: PRCommentPresentationClasses
}): React.JSX.Element | null {
  const t = useTranslate()
  if (isQueued) {
    return (
      <span className={presentation.statusBadgeQueued}>
        {t('auto.components.right.sidebar.checks.panel.content.b4e8a1c902', 'Queued')}
      </span>
    )
  }
  if (actionState === 'resolved') {
    return (
      <span className={presentation.statusBadgeResolved}>
        {t('auto.components.right.sidebar.checks.panel.content.8987d5a3dd', 'Resolved')}
      </span>
    )
  }
  return null
}
