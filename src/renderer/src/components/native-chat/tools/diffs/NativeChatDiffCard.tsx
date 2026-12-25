import { NativeChatExpandable } from '../../messages/disclosure/NativeChatExpandable'
import { Suspense, useLayoutEffect, useMemo, useRef } from 'react'
import { useNativeChatDisclosure } from '../../messages/disclosure/native-chat-disclosure-store'
import { NativeChatTimelineRightSlot } from '../../messages/events/native-chat-timeline-row'
import { FilePlus2, FileMinus2, FilePen } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { DiffLineCounts } from '../../../right-sidebar/source-control/listing/diff-line-counts'
import { NativeChatCopyButton } from '../../messages/actions/NativeChatCopyButton'
import { NativeChatToolFileTarget } from '../lines/NativeChatToolFileTarget'
import { nativeChatToolRowVerb } from '../lines/native-chat-tool-line-label'
import { nativeChatEditFilePatchText } from '../../../../../../shared/native-chat/tools/native-chat-edit-cards'
import {
  nativeChatEditFileBaseName,
  type NativeChatEditFile
} from '../../../../../../shared/native-chat/tools/native-chat-edit-model'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import {
  NativeChatDiffCardBody,
  warmNativeChatDiffCard
} from './native-chat-diff-card-body-preload'
import { NativeChatDiffView } from './NativeChatDiffView'

function VerbIcon({ kind }: { kind: NativeChatEditFile['changeKind'] }): React.JSX.Element {
  const className = 'size-3.5 shrink-0 text-chat-foreground-faint'
  if (kind === 'added') {
    return <FilePlus2 className={className} />
  }
  if (kind === 'deleted') {
    return <FileMinus2 className={className} />
  }
  return <FilePen className={className} />
}

/** Render file edits without invented line numbers; header-only changes have no empty disclosure. */
export function NativeChatDiffCard({
  file,
  revealSignal,
  onReveal,
  disclosureKey,
  initialOpen = false,
  compactHeader = false,
  displayPath
}: {
  file: NativeChatEditFile
  revealSignal?: number
  onReveal?: (element: HTMLElement) => void
  /** Identity this card's open state is remembered under while it is unmounted. */
  disclosureKey?: string
  initialOpen?: boolean
  compactHeader?: boolean
  displayPath?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { open: expanded, setOpen: setExpanded } = useNativeChatDisclosure(
    disclosureKey,
    initialOpen
  )
  const cardRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (revealSignal && cardRef.current) {
      setExpanded(true)
      // Reveal the requested file’s own card, not the enclosing turn that may contain several files.
      onReveal?.(cardRef.current)
    }
  }, [revealSignal, onReveal, setExpanded])
  const copyText = useMemo(() => nativeChatEditFilePatchText(file.lines), [file.lines])
  const hasBody = file.lines.length > 0
  const warm = hasBody ? () => warmNativeChatDiffCard(file.path) : undefined

  const body = hasBody ? (
    <RecoverableRenderErrorBoundary
      boundaryId="native-chat.diff-card-body"
      surface="terminal-workbench"
      resetKey={file.path}
      fallback={() => (
        <div
          className={cn(!compactHeader && 'ml-6', 'mt-1 max-h-72 overflow-auto scrollbar-sleek')}
        >
          <NativeChatDiffView
            lines={file.lines.map((line) =>
              line.kind === 'gap'
                ? { kind: 'meta', text: '⋯' }
                : { kind: line.kind, text: line.text }
            )}
          />
        </div>
      )}
    >
      <Suspense
        fallback={
          compactHeader ? (
            <div className="mt-1 rounded-lg border border-chat-code-border bg-chat-canvas px-2.5 py-2 text-xs text-muted-foreground">
              {t('common.loading', 'Loading…')}
            </div>
          ) : null
        }
      >
        <NativeChatDiffCardBody file={file} flush={compactHeader} />
      </Suspense>
    </RecoverableRenderErrorBoundary>
  ) : null

  if (compactHeader) {
    return (
      <div ref={cardRef} className="min-w-0">
        <div className="flex min-w-0 items-center justify-between gap-2 px-1">
          <span
            className="min-w-0 truncate font-mono text-xs text-muted-foreground"
            title={file.path}
          >
            {file.oldPath ? `${file.oldPath} → ` : ''}
            {displayPath ?? file.path}
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {file.truncated ? (
              <span className="shrink-0 text-xs text-muted-foreground">
                {t('components.native-chat.tool.diffTruncated', 'Diff truncated')}
              </span>
            ) : null}
            <NativeChatCopyButton
              text={copyText}
              label={t('components.native-chat.tool.copyDiff', 'Copy diff')}
              className="shrink-0"
            />
          </span>
        </div>
        {body}
      </div>
    )
  }

  return (
    <div ref={cardRef} className="my-1 min-w-0">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={() => hasBody && setExpanded(!expanded)}
          // Intent to open: load the grammar now so the rows draw on the opening frame.
          onPointerEnter={warm}
          onFocus={warm}
          className={cn(
            'group/timeline-row flex min-h-6.5 min-w-0 flex-1 items-center gap-2 rounded-md text-left font-sans text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
            hasBody ? 'cursor-pointer hover:bg-accent/20' : 'cursor-default'
          )}
          aria-expanded={hasBody ? expanded : undefined}
        >
          <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
            <VerbIcon kind={file.changeKind} />
          </span>
          <span className="-mr-[2px] flex min-w-0 items-baseline gap-2 overflow-x-clip pr-[2px]">
            <span className="shrink-0 text-chat-foreground-faint">
              {nativeChatToolRowVerb(file.changeKind, t)}
            </span>
            {file.oldPath ? (
              <>
                <span
                  className="min-w-0 truncate text-chat-foreground-faint line-through"
                  title={file.oldPath}
                  aria-hidden="true"
                >
                  {nativeChatEditFileBaseName(file.oldPath)}
                </span>
                <span className="sr-only">{file.oldPath}</span>
                <span className="shrink-0 text-chat-foreground-faint">→</span>
              </>
            ) : null}
            <NativeChatToolFileTarget
              path={file.path}
              label={nativeChatEditFileBaseName(file.path)}
              className="min-w-0 truncate text-chat-foreground"
              // A deleted file has nothing left to open.
              openable={file.changeKind !== 'deleted'}
            />
            <DiffLineCounts added={file.added} removed={file.removed} size="sm" />
            {file.truncated ? (
              <span className="shrink-0 text-xs text-chat-foreground-faint">
                {t('components.native-chat.tool.diffTruncated', 'Diff truncated')}
              </span>
            ) : null}
          </span>
          {hasBody ? (
            <NativeChatTimelineRightSlot kind="chevron" open={expanded} className="ms-0 size-3.5" />
          ) : null}
        </button>
        <NativeChatCopyButton
          text={copyText}
          label={t('components.native-chat.tool.copyDiff', 'Copy diff')}
          className="ml-auto shrink-0"
        />
      </div>
      {hasBody ? <NativeChatExpandable open={expanded}>{body}</NativeChatExpandable> : null}
    </div>
  )
}
