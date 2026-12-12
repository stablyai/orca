import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/class-names'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useBlurSaveOnUnmount } from '@/lib/text-input/focus/use-blur-save-on-unmount'
import { getInlineRenameCommit } from '@/lib/text-input/inline-rename-commit'
import { useTranslate } from '@/i18n/use-translate'

export type AgentSessionTitleRenameCommit =
  | { kind: 'cancel' }
  | { kind: 'save'; title: string | null }

/** Blank saves null so the automatic title can return. */
export function getAgentSessionTitleRenameCommit(
  currentTitle: string,
  nextTitle: string
): AgentSessionTitleRenameCommit {
  const commit = getInlineRenameCommit(currentTitle, nextTitle, { clearBlank: true })
  return commit.kind === 'cancel' ? commit : { kind: 'save', title: commit.text }
}

type AgentSessionTitleInlineRenameProps = {
  title: string
  canRename: boolean
  onRename: (title: string | null) => void
  className?: string
  /** Extra classes for the displayed title only, such as a model chip's width floor. */
  displayClassName?: string
  /** Overrides the display tooltip; null renders none so the row's own tooltip applies. */
  tooltipTitle?: string | null
  children: React.ReactNode
}

export function AgentSessionTitleInlineRename({
  title,
  canRename,
  onRename,
  className,
  displayClassName,
  tooltipTitle,
  children
}: AgentSessionTitleInlineRenameProps): React.JSX.Element {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(title)
  // Why: titles update live, so compare the draft with the name the field opened on.
  const openedTitleRef = useRef(title)
  const editingRef = useRef(false)
  const resolvedRef = useRef(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const closeEditor = useCallback(() => {
    editingRef.current = false
    setEditing(false)
  }, [])

  const openEditor = useCallback(() => {
    if (!canRename || editingRef.current) {
      return
    }
    editingRef.current = true
    resolvedRef.current = false
    openedTitleRef.current = title
    setValue(title)
    setEditing(true)
  }, [canRename, title])

  useEffect(() => {
    if (!editing) {
      return
    }
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [editing])

  const commit = useCallback(() => {
    if (resolvedRef.current) {
      return
    }
    resolvedRef.current = true
    const result = getAgentSessionTitleRenameCommit(openedTitleRef.current, value)
    if (result.kind === 'save') {
      onRename(result.title)
    }
    closeEditor()
  }, [closeEditor, onRename, value])

  const cancel = useCallback(() => {
    if (resolvedRef.current) {
      return
    }
    resolvedRef.current = true
    closeEditor()
  }, [closeEditor])

  useBlurSaveOnUnmount(() => editing && editingRef.current && !resolvedRef.current, commit)

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      event.stopPropagation()
      // Composition Enter confirms an IME candidate; a later Enter commits the rename.
      if (isImeCompositionKeyDown(event)) {
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        commit()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        cancel()
      }
    },
    [cancel, commit]
  )

  const stopRowEvent = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation()
  }, [])

  if (!editing) {
    return (
      <span
        className={cn('min-w-0', className, displayClassName)}
        title={tooltipTitle === null ? undefined : (tooltipTitle ?? title)}
        onDoubleClick={(event) => {
          if (!canRename) {
            return
          }
          event.preventDefault()
          event.stopPropagation()
          openEditor()
        }}
      >
        {children}
      </span>
    )
  }

  // One line, sized by the row's own type.
  return (
    <span
      className={cn(
        className,
        displayClassName,
        'grid max-w-full min-w-0 rounded-sm bg-input/30 px-1 outline outline-1 outline-ring ring-[3px] ring-ring/50'
      )}
    >
      <span aria-hidden className="invisible col-start-1 row-start-1 truncate whitespace-pre">
        {value || ' '}
      </span>
      <Input
        ref={inputRef}
        value={value}
        style={{ font: 'inherit' }}
        aria-label={t(
          'auto.components.agent.session.agent.session.title.inline.rename.1b80d13691',
          'Rename session'
        )}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={handleKeyDown}
        onClick={stopRowEvent}
        onDoubleClick={stopRowEvent}
        onPointerDown={stopRowEvent}
        surface="inline"
        className="col-start-1 row-start-1"
      />
    </span>
  )
}
