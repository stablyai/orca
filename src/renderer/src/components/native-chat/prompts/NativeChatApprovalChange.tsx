// @protected-copy: drawn inside the approval card's SecuritySurface.
import { FileCode } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { nativeChatEditFileBaseName } from '#shared/native-chat/tools/native-chat-edit-model'
import type { NativeChatApprovalChange as Change } from '#shared/native-chat/input/native-chat-approval-change'
import { DiffLineCounts } from '../../right-sidebar/source-control/listing/diff-line-counts'

/** The first changed lines an approval asks for; the card's Details shows all of it. */
export function NativeChatApprovalChange({ change }: { change: Change }): React.JSX.Element {
  const t = useTranslate()
  const { path } = change
  const name = path === null ? null : nativeChatEditFileBaseName(path)
  return (
    <div data-native-chat-approval-change="true" className="space-y-1.5">
      {path !== null && name !== null ? (
        <div className="flex min-w-0 items-center gap-2 text-xs" title={path}>
          <FileCode aria-hidden className="size-3.5 shrink-0" />
          <span className="shrink-0 text-chat-foreground">{name}</span>
          <span className="min-w-0 truncate">{path.slice(0, -name.length)}</span>
          {change.cut ? null : (
            <span className="ml-auto shrink-0">
              <DiffLineCounts added={change.added} removed={change.removed} size="sm" />
            </span>
          )}
        </div>
      ) : null}
      {change.everyMatch ? (
        <p className="text-xs text-chat-foreground">
          {t('components.native-chat.approval.everyMatch', 'Replaces every match in the file')}
        </p>
      ) : null}
      <div
        data-native-chat-code-content
        className="max-h-[6lh] overflow-hidden font-mono text-chat-code leading-relaxed"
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
