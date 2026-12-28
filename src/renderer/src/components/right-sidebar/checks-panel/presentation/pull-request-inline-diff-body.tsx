import {
  type ReactNode,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type { FileDiffMetadata, PostRenderPhase } from '@pierre/diffs'
import { FileDiff, type FileDiffOptions, WorkerPoolContext } from '@pierre/diffs/react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { MAX_AUTOMATIC_DIFF_CHANGED_LINES } from '@/components/editor/combined-diff/load-sections/combined-diff-on-demand-load'
import { getDiffSectionLoadErrorMessage } from '@/components/editor/combined-diff/load-sections/combined-diff-section-load-timeout'
import {
  NATIVE_CHAT_DIFF_RENDER_OPTIONS,
  useNativeChatDiffHighlighterFailed,
  useNativeChatDiffHighlighterReady,
  useNativeChatDiffWorkerPool,
  warmNativeChatDiffHighlighter
} from '@/components/native-chat/tools/diffs/native-chat-diff-worker-pool'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ChangedFileDiff } from '../review-actions/load-changed-file-diff'
import { asBranchEntry, type ChangedFile } from '../review-actions/open-changed-file'
import {
  CHANGES_SCROLLER,
  type ChangesInlineDiffs
} from '../review-actions/use-changes-inline-diffs'

const ImageDiffViewer = lazy(() => import('@/components/editor/diff/large-files/ImageDiffViewer'))

const LINE_HEIGHT = 19.5
const HIDDEN_ROW_HEIGHT = 24

const DIFF_OPTIONS = {
  ...NATIVE_CHAT_DIFF_RENDER_OPTIONS,
  diffStyle: 'unified',
  overflow: 'wrap',
  disableFileHeader: true,
  hunkSeparators: 'line-info',
  expansionLineCount: 20,
  diffIndicators: 'classic',
  parseDiffOptions: { preferredDiffLib: '@pierre/patches' },
  // Tints stay as the tokens define them, and a hidden-lines row is one flat bar across the pane.
  unsafeCSS: `
[data-line],[data-no-newline],[data-gutter-buffer],[data-column-number]{--mix-light:0%;--mix-dark:0%}
[data-column-number]{padding-inline:0 6px}
[data-line]{padding-inline:14px 12px;overflow-wrap:anywhere}
[data-line]:before{width:14px;text-align:center}
[data-line-type=change-addition]{--sign:var(--diff-added-gutter)}
[data-line-type=change-deletion]{--sign:var(--diff-removed-gutter)}
[data-line]:is([data-line-type=change-addition],[data-line-type=change-deletion]){background-image:linear-gradient(var(--sign),var(--sign)),linear-gradient(var(--background),var(--background));background-size:14px 100%;background-repeat:no-repeat}
[data-separator=line-info]{height:${HIDDEN_ROW_HEIGHT}px}
[data-gutter] [data-separator=line-info][data-expand-index] [data-separator-wrapper],
[data-gutter] [data-separator=line-info][data-expand-index] [data-separator-wrapper][data-separator-multi-button]{display:flex;padding:0 0 0 12px;background:var(--sidebar);color:var(--muted-foreground)}
[data-separator=line-info] [data-separator-wrapper] :is([data-expand-button],[data-separator-content]){height:100%;border:0;border-radius:0;background:none;color:inherit}
[data-separator=line-info] [data-separator-wrapper] [data-expand-button]{width:24px;min-width:0;justify-content:center}
[data-separator=line-info] [data-separator-wrapper] [data-separator-content]{flex:1;min-width:0;padding:0;font-size:12px}
[data-separator=line-info] [data-unmodified-lines]{flex:1;line-height:${HIDDEN_ROW_HEIGHT}px;padding-left:4px}
[data-separator=line-info] [data-separator-content]:hover{text-decoration:none}
[data-separator=line-info] [data-separator-wrapper]:hover,
[data-separator=line-info] [data-expand-button]:hover{background:var(--accent);color:var(--foreground)}
[data-separator=line-info] :is([data-expand-button],[data-unmodified-lines]):focus-visible{outline:2px solid var(--ring);outline-offset:-2px}`
} as const satisfies FileDiffOptions<undefined, undefined>

const DIFF_METRICS = {
  hunkLineCount: 50,
  lineHeight: LINE_HEIGHT,
  diffHeaderHeight: 0,
  hunkSeparatorHeight: HIDDEN_ROW_HEIGHT,
  spacing: 0
}

const DIFF_STYLE: React.CSSProperties & Record<`--${string}`, string> = {
  colorScheme: 'inherit',
  '--chat-foreground': 'var(--foreground)',
  '--diffs-font-family': 'var(--font-mono)',
  '--diffs-header-font-family': 'var(--font-sans)',
  '--diffs-font-size': '12px',
  '--diffs-line-height': `${LINE_HEIGHT}px`,
  '--diffs-tab-size': '4',
  '--diffs-min-number-column-width': '32px',
  '--diffs-gap-style': 'none',
  '--diffs-gap-block': '0px',
  '--diffs-gap-inline': '0px',
  '--diffs-light-bg': 'var(--background)',
  '--diffs-dark-bg': 'var(--background)',
  '--diffs-bg-context-override': 'var(--background)',
  '--diffs-bg-context-gutter-override': 'var(--background)',
  '--diffs-bg-buffer-override': 'var(--background)',
  '--diffs-bg-separator-override': 'var(--sidebar)',
  '--diffs-light': 'var(--foreground)',
  '--diffs-dark': 'var(--foreground)',
  '--diffs-fg-number-override': 'var(--muted-foreground)',
  '--diffs-addition-color-override': 'var(--diff-added)',
  '--diffs-deletion-color-override': 'var(--diff-removed)',
  '--diffs-bg-addition-override': 'var(--diff-added-background)',
  '--diffs-bg-deletion-override': 'var(--diff-removed-background)',
  '--diffs-bg-addition-number-override': 'var(--diff-added-gutter)',
  '--diffs-bg-deletion-number-override': 'var(--diff-removed-gutter)',
  '--diffs-bg-addition-emphasis-override': 'var(--diff-added-emphasis)',
  '--diffs-bg-deletion-emphasis-override': 'var(--diff-removed-emphasis)'
}

const OPENERS = '[data-expand-index] :is([data-expand-button],[data-unmodified-lines])'

/** The library draws its hidden-lines buttons for the pointer only. */
function labelOpeners(root: ShadowRoot, above: string, below: string): void {
  for (const number of root.querySelectorAll('[data-column-number]')) {
    number.setAttribute('aria-hidden', 'true')
  }
  for (const opener of root.querySelectorAll<HTMLElement>(`[data-gutter] ${OPENERS}`)) {
    const isArrow = opener.hasAttribute('data-expand-button')
    if (isArrow && !opener.closest('[data-separator-multi-button]')) {
      // A lone arrow and its text are one button that opens lines the arrow's way.
      opener.setAttribute('aria-hidden', 'true')
      const way = ['data-expand-up', 'data-expand-down'].find((name) => opener.hasAttribute(name))
      const text = opener.parentElement?.querySelector('[data-unmodified-lines]')
      if (way) {
        text?.setAttribute(way, '')
      }
      continue
    }
    opener.setAttribute('role', 'button')
    opener.tabIndex = 0
    if (isArrow) {
      opener.setAttribute('aria-label', opener.hasAttribute('data-expand-up') ? above : below)
    }
  }
}

/** Finds an opener's copy after a redraw: the same arrow, else what is left of its row. */
function openerSelectors(opener: HTMLElement): string[] {
  const index = opener.closest('[data-expand-index]')?.getAttribute('data-expand-index')
  const row = `[data-gutter] [data-expand-index="${index}"]`
  const way = ['data-expand-up', 'data-expand-down'].find((name) => opener.hasAttribute(name))
  return [...(way ? [`${row} [${way}][tabindex]`] : []), `${row} [tabindex]`]
}

function InlineDiff({ diff }: { diff: FileDiffMetadata }): React.JSX.Element {
  const t = useTranslate()
  const pool = useNativeChatDiffWorkerPool(diff)
  const pressed = useRef<string[] | null>(null)
  const above = t('auto.components.GitHubItemDialog.5664681624', 'Show more lines above')
  const below = t('auto.components.GitHubItemDialog.06c06e58ba', 'Show more lines below')
  const options = useMemo(
    () => ({
      ...DIFF_OPTIONS,
      onPostRender: (host: HTMLElement, _diff: unknown, phase: PostRenderPhase) => {
        if (phase === 'unmount' || !host.shadowRoot) {
          return
        }
        labelOpeners(host.shadowRoot, above, below)
        const selectors = pressed.current
        pressed.current = null
        // Opening lines redraws the row. With none left to open, focus stays with the file.
        if (selectors && !host.shadowRoot.activeElement) {
          const { shadowRoot } = host
          const next = selectors
            .map((selector) => shadowRoot.querySelector<HTMLElement>(selector))
            .find(Boolean)
          ;(next ?? host.closest<HTMLElement>('[tabindex]'))?.focus({ preventScroll: true })
        }
      }
    }),
    [above, below]
  )
  const pressOpener = (event: React.KeyboardEvent): void => {
    const opener = event.nativeEvent.composedPath()[0]
    if (
      (event.key === 'Enter' || event.key === ' ') &&
      opener instanceof HTMLElement &&
      opener.matches(OPENERS)
    ) {
      event.preventDefault()
      if (!event.repeat) {
        pressed.current = openerSelectors(opener)
        opener.click()
      }
    }
  }
  return (
    <div onKeyDown={pressOpener} className="isolate bg-background pb-1">
      <WorkerPoolContext value={pool}>
        <FileDiff fileDiff={diff} options={options} metrics={DIFF_METRICS} style={DIFF_STYLE} />
      </WorkerPoolContext>
    </div>
  )
}

function Notice({
  title,
  detail,
  children
}: {
  title: string
  detail?: string
  children?: ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-h-30 flex-col items-center justify-center gap-2 bg-background px-3 py-4 text-center text-[13px] leading-5 text-muted-foreground">
      <p className="font-medium text-foreground">{title}</p>
      {detail ? <p>{detail}</p> : null}
      {children}
    </div>
  )
}

function NoDiffBody({
  path,
  loaded
}: {
  path: string
  loaded: Exclude<ChangedFileDiff, { kind: 'diff' }>
}): React.JSX.Element {
  const t = useTranslate()
  switch (loaded.kind) {
    case 'image':
      return (
        <div className="bg-background">
          <Suspense fallback={<div className="h-80" />}>
            <ImageDiffViewer
              originalContent={loaded.original}
              modifiedContent={loaded.modified}
              filePath={path}
              mimeType={loaded.mimeType}
              sideBySide={false}
              layout="intrinsic"
            />
          </Suspense>
        </div>
      )
    case 'binary':
      return (
        <Notice
          title={t('auto.components.editor.DiffSectionBody.35d6afb5be', 'Binary file changed')}
          detail={t(
            'auto.components.editor.DiffSectionBody.72f71f52eb',
            'Text diff is unavailable for this file.'
          )}
        />
      )
    case 'renamed':
      return (
        <Notice title={t('pullRequestSidebar.renamedOnly', 'Renamed with no content changes')} />
      )
    case 'unchanged':
      return <Notice title={t('pullRequestSidebar.noTextChanges', 'No text changes')} />
    case 'too-large':
      return loaded.reason === 'render' ? (
        <Notice
          title={t(
            'auto.components.editor.LargeDiffFallback.7d424bb761',
            'This diff is too large to display safely.'
          )}
        />
      ) : (
        <Notice
          title={t('editor.diffTooLarge.title', 'File too large to diff')}
          detail={
            loaded.reason === 'connection'
              ? t(
                  'editor.diffTooLarge.connectionDetail',
                  'This diff is too large to open over a remote connection.'
                )
              : t(
                  'editor.diffTooLarge.detail',
                  'One version of this file is over 10 MB, so Orca doesn’t load it for a text diff.'
                )
          }
        />
      )
  }
}

/** About the height the diff will take, so little moves when it arrives. Narrow panes wrap more lines. */
function LoadingBody({ changedLines }: { changedLines: number }): React.JSX.Element {
  return (
    <div aria-hidden="true" className="@container [overflow-anchor:none]">
      <div
        style={
          changedLines > 0
            ? { height: `calc(${(changedLines + 8) * LINE_HEIGHT}px * var(--wrapped-lines))` }
            : undefined
        }
        className="min-h-30 bg-background [--wrapped-lines:1.7] @min-[320px]:[--wrapped-lines:1.35] @min-[560px]:[--wrapped-lines:1]"
      >
        <div className="flex animate-in flex-col gap-2 px-3 py-2 fade-in-0 fill-mode-backwards delay-150 motion-reduce:animate-none">
          {['w-3/5', 'w-4/5', 'w-2/5'].map((width) => (
            <span key={width} className={cn('h-3 rounded bg-muted-foreground/15', width)} />
          ))}
        </div>
      </div>
    </div>
  )
}

type BodyState = ChangedFileDiff | { kind: 'waiting' } | { kind: 'failed'; error: string }

/** One changed file's diff. It loads near the view and stays mounted, so opened lines survive scrolling and folding. */
export function PullRequestInlineDiffBody({
  file,
  diffs
}: {
  file: ChangedFile
  diffs: ChangesInlineDiffs
}): React.JSX.Element {
  const t = useTranslate()
  const { path, added = 0, removed = 0 } = asBranchEntry(file)
  const changedLines = added + removed
  const [asked, setAsked] = useState(changedLines <= MAX_AUTOMATIC_DIFF_CHANGED_LINES)
  const [state, setState] = useState<BodyState>({ kind: 'waiting' })
  const highlighterReady = useNativeChatDiffHighlighterReady()
  const highlighterFailed = useNativeChatDiffHighlighterFailed()
  const body = useRef<HTMLDivElement>(null)
  const loadAgain = useRef<(() => void) | null>(null)
  const latestFile = useRef(file)
  useLayoutEffect(() => {
    latestFile.current = file
  }, [file])

  useEffect(() => {
    const element = body.current
    const readDiff = diffs.load
    if (!asked || !element || !readDiff) {
      return undefined
    }
    let stopped = false
    let started = false
    let wakeWslDistro = false
    const load = async (): Promise<void> => {
      if (stopped || started) {
        return
      }
      started = true
      warmNativeChatDiffHighlighter(path)
      const next = await readDiff(latestFile.current, wakeWslDistro).catch(
        (error: unknown): BodyState => ({
          kind: 'failed',
          error: getDiffSectionLoadErrorMessage(error)
        })
      )
      if (!stopped) {
        setState(next)
      }
    }
    const nearView = diffs.loads.add(element, element.closest(CHANGES_SCROLLER), load)
    loadAgain.current = () => {
      started = false
      wakeWslDistro = true
      setState({ kind: 'waiting' })
      nearView.request()
    }
    return () => {
      stopped = true
      nearView.stop()
    }
  }, [asked, diffs, path])

  // The pressed button goes away, so focus stays with its file.
  const keepFocus = (): void => body.current?.focus({ preventScroll: true })

  let content: ReactNode
  if (!asked) {
    content = (
      <Notice
        title={t(
          'auto.components.editor.LargeDiffLoadPrompt.a0af0198aa',
          'Large diffs are not rendered by default.'
        )}
      >
        <Button
          type="button"
          variant="secondary"
          size="xs"
          onClick={() => {
            setAsked(true)
            keepFocus()
          }}
        >
          {t('auto.components.editor.LargeDiffLoadPrompt.f7fa7a40d0', 'Load diff')}
        </Button>
      </Notice>
    )
  } else if (state.kind === 'failed' || (state.kind === 'diff' && highlighterFailed)) {
    content = (
      <div
        role="alert"
        className="flex flex-wrap gap-x-2 bg-background px-3 py-2 text-[13px] leading-5 text-muted-foreground"
      >
        <span className="min-w-0 wrap-anywhere">
          {state.kind === 'failed' ? state.error : getDiffSectionLoadErrorMessage(null)}
        </span>
        <Button
          type="button"
          variant="link-quiet"
          size="inlineInherit"
          onClick={() => {
            loadAgain.current?.()
            keepFocus()
          }}
        >
          {t('common.retry', 'Retry')}
        </Button>
      </div>
    )
  } else if (state.kind === 'waiting' || (state.kind === 'diff' && !highlighterReady)) {
    content = <LoadingBody changedLines={changedLines} />
  } else if (state.kind === 'diff') {
    content = <InlineDiff diff={state.diff} />
  } else {
    content = <NoDiffBody path={path} loaded={state} />
  }
  return (
    <div
      ref={body}
      tabIndex={-1}
      aria-busy={asked && state.kind === 'waiting'}
      className="outline-none"
    >
      {content}
    </div>
  )
}
