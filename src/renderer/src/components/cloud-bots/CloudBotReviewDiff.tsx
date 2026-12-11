// The broker-computed review diff (DESIGN 7.2): built from GitHub objects, never from anything the
// worker uploaded. Read-only: files, line counts and patches, folded per file.
import React, { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type * as z from 'zod'
import type { ReviewDiffResponse } from '../../../../shared/cloud-bots/cloud-bots-inspect-wire'

type ReviewDiff = z.infer<typeof ReviewDiffResponse>
type DiffFile = ReviewDiff['files'][number]

function lineClass(line: string): string | undefined {
  if (line.startsWith('+')) {
    return 'bg-[var(--diff-added-background)]'
  }
  if (line.startsWith('-')) {
    return 'bg-[var(--diff-removed-background)]'
  }
  if (line.startsWith('@@')) {
    return 'text-muted-foreground'
  }
  return undefined
}

function FileSection({ file, open }: { file: DiffFile; open: boolean }): React.JSX.Element {
  const t = useTranslate()
  // A folded file keeps no patch in the DOM, so long diffs stay light.
  const [shown, setShown] = useState(open)
  return (
    <details
      open={open}
      onToggle={(event) => setShown(event.currentTarget.open)}
      className="group border-b border-border last:border-b-0"
    >
      <summary className="flex w-full cursor-pointer list-none items-center gap-1.5 px-2 py-1.5 text-left text-xs outline-none hover:bg-accent/60 focus-visible:bg-accent/60 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        <span className="min-w-0 flex-1 truncate font-mono">
          {file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
        </span>
        <span className="shrink-0 font-mono tabular-nums text-[var(--diff-added)]">
          +{file.additions}
        </span>
        <span className="shrink-0 font-mono tabular-nums text-[var(--diff-removed)]">
          −{file.deletions}
        </span>
      </summary>
      {!shown ? null : file.patch ? (
        <pre className="overflow-x-auto py-1 font-mono text-2xs leading-4 scrollbar-sleek">
          {file.patch.split('\n').map((line, index) => (
            <div key={index} className={cn('px-3 whitespace-pre', lineClass(line))}>
              {line || ' '}
            </div>
          ))}
        </pre>
      ) : (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          {t('cloudBots.diff.noPatch', 'No text changes to show (binary or too large).')}
        </p>
      )}
    </details>
  )
}

export function CloudBotReviewDiff({ diff }: { diff: ReviewDiff }): React.JSX.Element {
  const t = useTranslate()
  const added = diff.files.reduce((sum, file) => sum + file.additions, 0)
  const removed = diff.files.reduce((sum, file) => sum + file.deletions, 0)
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">
        {t('cloudBots.diff.summary', '{{count}} files changed', {
          count: diff.filesChanged,
          defaultValue_one: '{{count}} file changed'
        })}
        {' · '}
        <span className="font-mono text-[var(--diff-added)]">+{added}</span>{' '}
        <span className="font-mono text-[var(--diff-removed)]">−{removed}</span>
      </p>
      <div className="overflow-hidden rounded-md border border-border">
        {diff.files.map((file, index) => (
          <FileSection key={file.path} file={file} open={index < 3} />
        ))}
      </div>
    </div>
  )
}
