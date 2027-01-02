import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import React, { useState } from 'react'
import { flushSync } from 'react-dom'
import { Plus } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import type { GitHubProjectLabel, GitHubProjectUser } from '#shared/github/projects/project-types'
import { chipStyle, labelChipColors } from '../../github/github-chip-colors'

export function EmptyProjectCell({ label }: { label: string }): React.JSX.Element {
  return (
    <span className="inline-flex h-6 max-w-full items-center gap-1 rounded-md border border-dashed border-border/70 bg-input/30 px-2 text-xs text-muted-foreground/80 shadow-xs hover:border-border hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:hover:bg-input/50">
      <Plus className="size-3 shrink-0" />
      <span className="truncate">{label}</span>
    </span>
  )
}

/** An open edit. `from` is the value it started on, so a refresh underneath is neither lost nor undone. */
type OpenEdit = { from: string; draft: string }

export function ProjectTextCell({
  value,
  editable,
  numeric,
  placeholder,
  label,
  onCommit
}: {
  value: string
  editable: boolean
  numeric?: boolean
  placeholder: string
  label: string
  onCommit: (next: string) => void
}): React.JSX.Element {
  const [edit, setEdit] = useState<OpenEdit | null>(null)
  if (!editable) {
    return <span className="truncate text-xs">{value}</span>
  }
  if (!edit) {
    return (
      <button
        type="button"
        onClick={() => setEdit({ from: value, draft: value })}
        className="flex h-full w-full cursor-pointer items-center px-1 text-left text-xs hover:underline"
      >
        {value || <EmptyProjectCell label={placeholder} />}
      </button>
    )
  }
  const commit = (input: HTMLInputElement): void => {
    setEdit(null)
    // A number input reads '2-3' as '', which would clear the field on GitHub.
    if (edit.draft !== edit.from && edit.draft !== value && !input.validity.badInput) {
      onCommit(edit.draft)
    }
  }
  return (
    <Input
      autoFocus
      aria-label={label}
      type={numeric ? 'number' : 'text'}
      value={edit.draft}
      onChange={(event) => setEdit({ ...edit, draft: event.target.value })}
      onBlur={(event) => {
        const input = event.currentTarget
        runOnFieldLeave(input, () => commit(input))
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit(event.currentTarget)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          setEdit(null)
        }
      }}
      className="h-6 text-xs"
    />
  )
}

export function ProjectDateCell({
  value,
  editable,
  label,
  onCommit
}: {
  value: string
  editable: boolean
  label: string
  onCommit: (next: string) => void
}): React.JSX.Element {
  const [edit, setEdit] = useState<OpenEdit | null>(null)
  if (!editable) {
    return <span className="text-xs">{value}</span>
  }
  return (
    <ImeInput
      type="date"
      aria-label={label}
      value={edit?.draft ?? value}
      // Coming back from another app focuses the field again, mid-edit.
      onFocus={() => setEdit((open) => open ?? { from: value, draft: value })}
      onChange={(event) => setEdit({ from: edit?.from ?? value, draft: event.target.value })}
      onBlur={(event) => {
        const input = event.currentTarget
        runOnFieldLeave(input, () => {
          setEdit(null)
          // A half-typed or impossible date (02/31) reads as '', which would clear the field on GitHub.
          if (input.validity.badInput) {
            input.value = value
          } else if (edit && edit.draft !== edit.from && edit.draft !== value) {
            onCommit(edit.draft)
          }
        })
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          // Why: blur() runs onBlur at once; without the flush it saves the edit.
          flushSync(() => setEdit(null))
          event.currentTarget.blur()
        }
      }}
      className="h-6 cursor-pointer rounded border border-border/50 bg-background px-1 text-xs"
    />
  )
}

export function ProjectLabelChip({ label }: { label: GitHubProjectLabel }): React.JSX.Element {
  return (
    <span
      className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none text-[var(--github-project-chip-fg-light)] dark:text-[var(--github-project-chip-fg-dark)]"
      style={chipStyle(labelChipColors(label.color))}
    >
      {label.name}
    </span>
  )
}

export function ProjectUserChip({ user }: { user: GitHubProjectUser }): React.JSX.Element {
  if (user.avatarUrl) {
    return (
      <img
        src={user.avatarUrl}
        alt={user.login}
        title={user.login}
        className="size-5 rounded-full border border-border/40"
      />
    )
  }
  return (
    <span
      title={user.login}
      className="inline-flex size-5 items-center justify-center rounded-full bg-muted text-[10px]"
    >
      {user.login.slice(0, 1).toUpperCase()}
    </span>
  )
}
