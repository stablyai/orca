import type { ReactNode } from 'react'
import { Trans } from 'react-i18next'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Worktree } from '#shared/worktree/types'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { i18n } from '@/i18n/i18n'

/** Every sentence a cloud VM's answer can lead to, stacked so that the question keeps its size. */
export function CloudVmSentences({
  sentences,
  shown,
  children
}: {
  /** By the number of cloud VMs lost. */
  sentences: readonly string[]
  /** Null until the VM has answered. */
  shown: number | null
  children?: (sentence: string) => ReactNode
}): React.JSX.Element {
  const render = (sentence: string): ReactNode => children?.(sentence) ?? sentence
  if (sentences.length === 1) {
    return <>{render(sentences[0])}</>
  }
  return (
    <span className="grid grid-cols-1" aria-live="polite">
      {sentences.map((sentence, vmCount) => (
        <span
          key={sentence}
          className={cn('col-start-1 row-start-1', vmCount !== shown && 'invisible')}
        >
          {render(sentence)}
        </span>
      ))}
    </span>
  )
}

function DeleteWorktreeDialogDescription({
  descriptions,
  shownDescription,
  targetClassName,
  targetName
}: {
  /** Translated sentences from delete-worktree-dialog-copy with <target> / <descendants> tags, by cloud VMs lost. */
  descriptions: readonly string[]
  shownDescription: number | null
  targetClassName: string
  targetName: string | undefined
}): React.JSX.Element {
  return (
    <DialogDescription>
      <CloudVmSentences sentences={descriptions} shown={shownDescription}>
        {(description) => (
          <Trans
            i18n={i18n}
            defaults={description}
            components={{
              target: <span className={targetClassName}>{targetName}</span>,
              descendants: <span className="font-medium text-foreground" />
            }}
          />
        )}
      </CloudVmSentences>
    </DialogDescription>
  )
}

/** Question title, an "On devbox-2" line for remote workspaces, then the one consequence line. */
export function DeleteWorktreeDialogHeading({
  title,
  worktree,
  hostLabelById,
  mainWorktreeBlocker,
  ...description
}: {
  title: string
  worktree: Worktree | null
  hostLabelById: ReadonlyMap<ExecutionHostId, string>
  /** The main worktree can't be deleted; this replaces the consequence line. */
  mainWorktreeBlocker: string | null
  descriptions: readonly string[]
  shownDescription: number | null
  targetClassName: string
  targetName: string | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const host = parseExecutionHostId(worktree?.hostId)
  const remoteHostLabel = host && host.kind !== 'local' ? hostLabelById.get(host.id) : undefined
  return (
    <DialogHeader>
      <DialogTitle title={title}>
        <span className="block min-w-0 truncate">{title}</span>
      </DialogTitle>
      {remoteHostLabel ? (
        <DialogDescription size="compact">
          {t('worktree.delete.onHost', 'On {{host}}', { host: remoteHostLabel })}
        </DialogDescription>
      ) : null}
      {mainWorktreeBlocker ? (
        <p className="text-[13px] text-muted-foreground">{mainWorktreeBlocker}</p>
      ) : (
        <DeleteWorktreeDialogDescription {...description} />
      )}
    </DialogHeader>
  )
}
