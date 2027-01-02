// @protected-copy: drawn inside the approval card's SecuritySurface.
import { FileCode } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { nativeChatEditFileBaseName } from '#shared/native-chat/tools/native-chat-edit-model'
import type { NativeChatApprovalChange as Change } from '#shared/native-chat/input/native-chat-approval-change'
import { DiffLineCounts } from '../../right-sidebar/source-control/listing/diff-line-counts'

/** The change an approval asks for, scrollable past the card's six-line preview; Details opens the full text. */
export function NativeChatApprovalChange({ change }: { change: Change }): React.JSX.Element {
  const { path } = change
  const name = path === null ? null : nativeChatEditFileBaseName(path)
  return (
    <div data-native-chat-approval-change="true" className="space-y-1.5">
      {path !== null && name !== null ? (
        <div className="flex min-w-0 items-center gap-2 text-xs" title={path}>
          <FileCode aria-hidden className="size-3.5 shrink-0" />
          <span className="shrink-0 text-chat-foreground">{name}</span>
          <span className="min-w-0 truncate">{path.slice(0, -name.length)}</span>
          <span className="ml-auto shrink-0">
            <DiffLineCounts added={change.added} removed={change.removed} size="sm" />
          </span>
        </div>
      ) : null}
      <div
        data-native-chat-code-content
        // Focusable so the whole change can be scrolled from the keyboard.
        tabIndex={0}
        className="max-h-[6lh] overflow-y-auto font-mono text-chat-code leading-relaxed scrollbar-sleek scrollbar-sleek-persistent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {change.lines.map((line) => (
          <div
            key={line.row}
            className={cn(
              'whitespace-pre-wrap break-words pr-2 pl-[calc(0.5rem+2ch)] -indent-[2ch]',
              line.startsRegion && 'mt-1',
              line.kind === 'add'
                ? 'bg-[var(--diff-added-background)] text-chat-diff-added'
                : 'bg-[var(--diff-removed-background)] text-chat-diff-removed'
            )}
          >
            {line.kind === 'add' ? '+' : '-'} {line.text}
          </div>
        ))}
      </div>
    </div>
  )
}
