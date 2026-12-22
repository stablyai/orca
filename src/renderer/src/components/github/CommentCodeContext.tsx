import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { detectLanguage } from '../../../../shared/editor-language/editor-language-detect'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { wslNotRunningRefusalDistro } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { loadAfterMonacoUiLocale } from '@/lib/editor/monaco/monaco-ui-locale'
import {
  createCommentCodeContextExpansionState,
  resolveCommentCodeContextExpansionState,
  updateCommentCodeContextExpansionState,
  type CommentCodeContextLineUpdate
} from '@/components/github/comment-code-context-state'
import {
  CommentCodeContextControls,
  CommentCodeContextRange
} from '@/components/github/CommentCodeContextToolbar'
import { PlainCodeExcerpt } from '@/components/github/PlainCodeExcerpt'
import {
  getOutdatedPrCommentCodeContext,
  getPrCommentCodeContext
} from '@/components/github/pr-comment-code-context'
import { getPRFileContentsRenderLimit } from '@/components/github/pr-file-diff-mapping'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type { PRComment } from '../../../../shared/github/comments/comment-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import type {
  GitHubPRFile,
  GitHubPRFileContents
} from '../../../../shared/github/pull-requests/pull-request-types'

const MonacoCodeExcerpt = lazy(() =>
  loadAfterMonacoUiLocale(() => import('@/components/editor/monaco/MonacoCodeExcerpt'))
)

const CODE_CONTEXT_FALLBACK_LINES = 20
const CODE_CONTEXT_MAX_BLOCK_LINES = CODE_CONTEXT_FALLBACK_LINES * 2 + 1
const CODE_CONTEXT_LINE_HEIGHT_PX = 20
const CODE_CONTEXT_CHROME_HEIGHT_PX = 40
const CODE_CONTEXT_SKELETON_CONTEXT_LINES = 3
const CODE_CONTEXT_SKELETON_MIN_HEIGHT_PX = 120
const CODE_CONTEXT_SKELETON_MAX_HEIGHT_PX = 240
const CODE_CONTEXT_SKELETON_WIDTHS = ['w-3/5', 'w-4/5', 'w-2/3', 'w-11/12', 'w-1/2', 'w-3/4']

/** Why: each host owns a private PR file-contents cache, so the loader is injected instead of shared. */
export type LoadPRFileContents = (args: {
  repoPath: string
  repoId: string
  sourceContext?: TaskSourceContext | null
  prNumber: number
  prRepo?: GitHubOwnerRepo | null
  file: GitHubPRFile
  headSha: string
  baseSha: string
  wakeWslDistro?: boolean
}) => Promise<GitHubPRFileContents>

export function CommentCodeContext({
  comment,
  repoPath,
  repoId,
  sourceContext,
  prNumber,
  prRepo,
  files,
  headSha,
  baseSha,
  loadPRFileContents
}: {
  comment: PRComment
  repoPath: string | null
  repoId: string
  sourceContext?: TaskSourceContext | null
  prNumber: number
  prRepo?: GitHubOwnerRepo | null
  files: GitHubPRFile[]
  headSha: string | undefined
  baseSha: string | undefined
  loadPRFileContents: LoadPRFileContents
}): React.JSX.Element | null {
  const t = useTranslate()
  const [contents, setContents] = useState<GitHubPRFileContents | null>(null)
  const [error, setError] = useState(false)
  // A stopped WSL distro's refusal; its Retry is a user act that may start the distro.
  const [wslRefusal, setWslRefusal] = useState<string | null>(null)
  const [retryNonce, setRetryNonce] = useState(0)
  const wakeOnNextLoad = useRef(false)
  const [contextExpansionState, setContextExpansionState] = useState(() =>
    createCommentCodeContextExpansionState(comment.id)
  )
  const file = useMemo(
    () => files.find((candidate) => candidate.path === comment.path),
    [comment.path, files]
  )
  const line = comment.line
  const startLine = comment.startLine ?? line
  const isOutdated = comment.isOutdated === true

  useEffect(() => {
    setContents(null)
    setError(false)
    setWslRefusal(null)
    const wakeWslDistro = wakeOnNextLoad.current
    wakeOnNextLoad.current = false
    if (isOutdated || !repoPath || !file || !headSha || !baseSha || !line || file.isBinary) {
      return
    }
    let cancelled = false
    loadPRFileContents({
      repoPath,
      repoId,
      sourceContext,
      prNumber,
      prRepo,
      file,
      headSha,
      baseSha,
      ...(wakeWslDistro ? { wakeWslDistro: true } : {})
    })
      .then((result) => {
        if (!cancelled) {
          setContents(result)
        }
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setError(true)
          setWslRefusal(
            wslNotRunningRefusalDistro(loadError) === null
              ? null
              : (readIpcErrorDetail(loadError) ?? null)
          )
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    baseSha,
    file,
    headSha,
    isOutdated,
    line,
    loadPRFileContents,
    prNumber,
    prRepo,
    repoId,
    repoPath,
    retryNonce,
    sourceContext
  ])

  const resolvedContextExpansionState = resolveCommentCodeContextExpansionState(
    contextExpansionState,
    comment.id
  )
  if (resolvedContextExpansionState !== contextExpansionState) {
    // Why: comment rows can be reused on PR refresh; reset before paint so the previous comment's expanded context isn't shown on the next.
    setContextExpansionState(resolvedContextExpansionState)
  }
  const contextBefore = resolvedContextExpansionState.contextBefore
  const contextAfter = resolvedContextExpansionState.contextAfter
  const setContextBefore = useCallback(
    (contextBeforeUpdate: CommentCodeContextLineUpdate) => {
      setContextExpansionState((current) =>
        updateCommentCodeContextExpansionState(current, comment.id, {
          contextBefore: contextBeforeUpdate
        })
      )
    },
    [comment.id]
  )
  const setContextAfter = useCallback(
    (contextAfterUpdate: CommentCodeContextLineUpdate) => {
      setContextExpansionState((current) =>
        updateCommentCodeContextExpansionState(current, comment.id, {
          contextAfter: contextAfterUpdate
        })
      )
    },
    [comment.id]
  )

  const historicalContext = isOutdated ? getOutdatedPrCommentCodeContext(comment) : null
  if (isOutdated && !historicalContext) {
    return null
  }

  if (!isOutdated && wslRefusal) {
    return (
      <div className="mb-3 flex items-center gap-2 rounded-md border border-border/40 bg-muted/20 px-3 py-2 text-[12px] text-muted-foreground">
        <span className="min-w-0 flex-1">{wslRefusal}</span>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            wakeOnNextLoad.current = true
            setRetryNonce((value) => value + 1)
          }}
        >
          {t('common.retry', 'Retry')}
        </Button>
      </div>
    )
  }

  if (!comment.path || !line || (!isOutdated && (!file || file.isBinary || error))) {
    return null
  }

  if (!isOutdated && !contents) {
    return (
      <CommentCodeContextSkeleton
        line={line}
        startLine={startLine}
        contextBefore={contextBefore}
        contextAfter={contextAfter}
      />
    )
  }

  // Why: LEFT threads count lines of the removed (original) text.
  const currentContext =
    !isOutdated && contents && !getPRFileContentsRenderLimit(contents).limited
      ? getPrCommentCodeContext({
          source:
            comment.side === 'LEFT' ? contents.original : contents.modified || contents.original,
          line,
          startLine,
          contextBefore,
          contextAfter,
          fallbackLines: CODE_CONTEXT_FALLBACK_LINES,
          maxBlockLines: CODE_CONTEXT_MAX_BLOCK_LINES
        })
      : null
  const codeContext = historicalContext ?? currentContext
  if (!codeContext) {
    return null
  }
  const { selectedLines, commentFrom, commentTo, from } = codeContext
  const language = detectLanguage(comment.path)

  return (
    <div className="mb-3 overflow-hidden rounded-md border border-border/50 bg-muted/20">
      <div className="flex flex-wrap items-center gap-2 border-b border-border/40 px-3 py-1.5 text-[11px] text-muted-foreground">
        <CommentCodeContextRange path={comment.path} context={codeContext} />
        {currentContext && (
          <CommentCodeContextControls
            context={currentContext}
            expanded={contextBefore > 0 || contextAfter > 0}
            setContextBefore={setContextBefore}
            setContextAfter={setContextAfter}
          />
        )}
      </div>
      <Suspense
        fallback={
          <PlainCodeExcerpt
            lines={selectedLines}
            firstLineNumber={from}
            highlightedStartLine={commentFrom}
            highlightedEndLine={commentTo}
          />
        }
      >
        <MonacoCodeExcerpt
          lines={selectedLines}
          firstLineNumber={from}
          highlightedStartLine={commentFrom}
          highlightedEndLine={commentTo}
          language={language}
        />
      </Suspense>
    </div>
  )
}

function CommentCodeContextSkeleton({
  line,
  startLine,
  contextBefore,
  contextAfter
}: {
  line: number
  startLine: number | null | undefined
  contextBefore: number
  contextAfter: number
}): React.JSX.Element {
  const t = useTranslate()
  const commentedLineCount = Math.abs(line - (startLine ?? line)) + 1
  const estimatedLines =
    commentedLineCount + contextBefore + contextAfter + CODE_CONTEXT_SKELETON_CONTEXT_LINES
  const skeletonMinHeightPx = Math.min(
    CODE_CONTEXT_SKELETON_MAX_HEIGHT_PX,
    Math.max(
      CODE_CONTEXT_SKELETON_MIN_HEIGHT_PX,
      CODE_CONTEXT_CHROME_HEIGHT_PX + estimatedLines * CODE_CONTEXT_LINE_HEIGHT_PX
    )
  )
  const skeletonRows = Math.min(
    8,
    Math.max(
      3,
      Math.floor(
        (skeletonMinHeightPx - CODE_CONTEXT_CHROME_HEIGHT_PX) / CODE_CONTEXT_LINE_HEIGHT_PX
      )
    )
  )
  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-3 overflow-hidden rounded-md border border-border/50 bg-muted/20"
      style={{ minHeight: skeletonMinHeightPx }}
    >
      <div className="flex items-center gap-2 border-b border-border/40 px-3 py-1.5 text-[11px] text-muted-foreground">
        <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
        {t('auto.components.GitHubItemDialog.db61d76cd5', 'Loading code context…')}
      </div>
      <div aria-hidden="true" className="py-1">
        {Array.from({ length: skeletonRows }).map((_, index) => (
          <div key={index} className="flex h-5 items-center">
            <span className="w-12 shrink-0 border-r border-border/40 px-2">
              <span className="ml-auto block h-2.5 w-5 animate-pulse rounded bg-muted/50" />
            </span>
            <span className="min-w-0 flex-1 px-3">
              <span
                className={`block h-2.5 animate-pulse rounded bg-muted/50 ${CODE_CONTEXT_SKELETON_WIDTHS[index % CODE_CONTEXT_SKELETON_WIDTHS.length]}`}
              />
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
