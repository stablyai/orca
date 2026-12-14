import { useEffect, useMemo } from 'react'
import type { PostRenderPhase } from '@pierre/diffs'
import { FileDiff, WorkerPoolContext, type FileDiffOptions } from '@pierre/diffs/react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatEditFile } from '../../../../../../shared/native-chat/tools/native-chat-edit-model'
import { NativeChatDiffView } from './NativeChatDiffView'
import { nativeChatEditFileDiff } from './native-chat-edit-file-diff'
import {
  NATIVE_CHAT_DIFF_RENDER_OPTIONS,
  useNativeChatDiffHighlighterFailed,
  useNativeChatDiffHighlighterReady,
  useNativeChatDiffWorkerPool,
  warmNativeChatDiffHighlighter
} from './native-chat-diff-worker-pool'

const DIFF_OPTIONS = {
  ...NATIVE_CHAT_DIFF_RENDER_OPTIONS,

  disableFileHeader: true,
  hunkSeparators: 'simple',
  diffIndicators: 'classic',
  parseDiffOptions: { preferredDiffLib: '@pierre/patches' },
  // Rows take the chat's diff tints as they are; the library otherwise fades them toward the surface.
  unsafeCSS:
    '[data-line],[data-no-newline],[data-gutter-buffer],[data-column-number]{--mix-light:0%;--mix-dark:0%}'
} as const satisfies FileDiffOptions<undefined, undefined>

/** Chat tokens for the diff's shadow root; custom properties and color-scheme inherit across it. */
const DIFF_STYLE: React.CSSProperties & Record<`--${string}`, string> = {
  colorScheme: 'inherit',
  '--diffs-font-family': 'var(--chat-code-font-family, var(--font-mono))',
  '--diffs-header-font-family': 'inherit',
  '--diffs-font-size': 'var(--text-chat-code)',
  '--diffs-line-height': 'calc(var(--text-chat-code) * 1.625)',
  '--diffs-tab-size': '4',
  // The card box pads and paints the code surface; a second translucent layer inside would darken it.
  '--diffs-gap-block': '0px',
  '--diffs-light-bg': 'transparent',
  '--diffs-dark-bg': 'transparent',
  '--diffs-bg-context-override': 'transparent',
  '--diffs-bg-context-gutter-override': 'transparent',
  '--diffs-bg-buffer-override': 'transparent',
  '--diffs-bg-separator-override': 'var(--chat-code-border)',
  '--diffs-light': 'var(--chat-foreground)',
  '--diffs-dark': 'var(--chat-foreground)',
  '--diffs-fg-number-override': 'var(--chat-foreground-faint)',
  '--diffs-addition-color-override': 'var(--chat-diff-added)',
  '--diffs-deletion-color-override': 'var(--chat-diff-removed)',
  '--diffs-bg-addition-override': 'var(--diff-added-background)',
  '--diffs-bg-deletion-override': 'var(--diff-removed-background)',
  '--diffs-bg-addition-number-override': 'var(--diff-added-gutter)',
  '--diffs-bg-deletion-number-override': 'var(--diff-removed-gutter)',
  '--diffs-bg-addition-emphasis-override': 'var(--diff-added-emphasis)',
  '--diffs-bg-deletion-emphasis-override': 'var(--diff-removed-emphasis)'
}

/** Line numbers are decoration a screen reader would read ahead of the code; region breaks get the old row's label. */
function labelRenderedDiff(host: HTMLElement, phase: PostRenderPhase, gapLabel: string): void {
  const root = host.shadowRoot
  if (phase === 'unmount' || !root) {
    return
  }
  for (const gutter of root.querySelectorAll('[data-gutter]')) {
    gutter.setAttribute('aria-hidden', 'true')
  }
  for (const separator of root.querySelectorAll('[data-content] [data-separator]')) {
    separator.setAttribute('role', 'separator')
    separator.setAttribute('aria-label', gapLabel)
  }
}

/** Mounted only while a card is open, so collapsed cards build no diff and hold no workers. */
export default function NativeChatDiffCardBody({
  file,
  inPane = false
}: {
  inPane?: boolean
  file: NativeChatEditFile
}): React.JSX.Element | null {
  // A highlighter that cannot load (a stale or offline web client) would never draw the rows.
  const highlighterFailed = useNativeChatDiffHighlighterFailed()
  const converted = nativeChatEditFileDiff(file, inPane)
  const highlighterReady = useNativeChatDiffHighlighterReady()
  const ready = !highlighterFailed && highlighterReady
  const pool = useNativeChatDiffWorkerPool(ready ? converted?.diff : undefined)
  const t = useTranslate()
  const gapLabel = t('components.native-chat.tool.diffGap', 'Lines not shown')
  const options = useMemo<FileDiffOptions<undefined, undefined>>(
    () => ({
      ...DIFF_OPTIONS,
      diffStyle: inPane ? 'split' : 'unified',
      overflow: inPane ? 'scroll' : 'wrap',
      disableLineNumbers: !converted?.showLineNumbers,
      onPostRender: (host: HTMLElement, _diff: unknown, phase: PostRenderPhase) =>
        labelRenderedDiff(host, phase, gapLabel)
    }),
    [converted?.showLineNumbers, gapLabel, inPane]
  )
  useEffect(() => warmNativeChatDiffHighlighter(file.path), [file.path])
  if (!converted) {
    return null
  }
  if (!ready) {
    if (inPane && !highlighterFailed) {
      return (
        <div className="p-3 text-sm text-muted-foreground">
          {t('auto.components.editor.EditorContent.c88c73a0d3', 'Loading diff...')}
        </div>
      )
    }
    return (
      <div className="ml-6 mt-1 max-h-72 overflow-auto scrollbar-sleek">
        <NativeChatDiffView
          lines={file.lines.map((line) =>
            line.kind === 'gap' ? { kind: 'meta', text: '⋯' } : { kind: line.kind, text: line.text }
          )}
        />
      </div>
    )
  }
  return (
    // Focusable so the rows can be scrolled from the keyboard.
    <div
      data-native-chat-code-content
      tabIndex={0}
      className={
        inPane
          ? 'min-w-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
          : 'ml-6 mt-1 max-h-72 overflow-auto rounded-lg border border-chat-code-border bg-chat-code-surface py-1 scrollbar-sleek focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
      }
    >
      <WorkerPoolContext value={pool}>
        <FileDiff fileDiff={converted.diff} options={options} style={DIFF_STYLE} />
      </WorkerPoolContext>
    </div>
  )
}
