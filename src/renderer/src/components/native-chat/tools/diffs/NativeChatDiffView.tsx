import { cn } from '@/lib/class-names'
import type { NativeChatDiffLine as DiffLine } from '../../../../../../shared/native-chat/tools/native-chat-diff'

export function NativeChatDiffView({
  lines,
  flush = false
}: {
  lines: DiffLine[]
  /** Without a box of its own. */
  flush?: boolean
}): React.JSX.Element {
  return (
    <div
      data-native-chat-code-content
      className={cn(
        'overflow-hidden py-1 font-mono text-chat-code leading-relaxed text-chat-foreground',
        !flush && 'rounded-lg border border-chat-code-border bg-chat-code-surface'
      )}
    >
      {lines.map((line, i) => (
        <div
          key={i}
          className={cn(
            'whitespace-pre-wrap break-words px-2',
            line.kind === 'add' && 'bg-[var(--diff-added-background)] text-chat-diff-added',
            line.kind === 'del' && 'bg-[var(--diff-removed-background)] text-chat-diff-removed',
            line.kind === 'meta' && 'text-chat-foreground-faint',
            line.kind === 'context' && 'text-chat-foreground'
          )}
        >
          {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
          {line.text}
        </div>
      ))}
    </div>
  )
}
