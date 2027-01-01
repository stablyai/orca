import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { withoutPastedWindowsPathWrapping } from '#shared/file-access/typed-wsl-host-path'

export type WorktreeVisibilitySourceAddResult =
  | 'added'
  | 'invalid-path'
  | 'duplicate-path'
  | 'limit'
  | 'save-failed'

export function WorktreeVisibilitySourceAddForm({
  disabled,
  compact = false,
  footer = false,
  onAdd,
  onDraftChange
}: {
  disabled: boolean
  compact?: boolean
  /** One line for a dialog footer: the button, then field, Cancel and Add side by side. */
  footer?: boolean
  onAdd: (rootPath: string) => Promise<WorktreeVisibilitySourceAddResult>
  onDraftChange?: (dirty: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const collapsible = compact || footer
  const [expanded, setExpanded] = useState(!collapsible)
  const [rootPath, setRootPath] = useState('')
  const [inputError, setInputError] = useState<string | null>(null)

  const handleAdd = async (event: React.FormEvent) => {
    event.preventDefault()
    setInputError(null)
    if (!rootPath.trim()) {
      setInputError(
        t(
          'auto.components.sidebar.WorktreeVisibilitySourceList.invalidPath',
          'Enter an absolute path for this host.'
        )
      )
      return
    }
    // Explorer's "Copy as path" adds quotes, and a quoted path is not an absolute one.
    const result = await onAdd(withoutPastedWindowsPathWrapping(rootPath))
    if (result === 'added') {
      setRootPath('')
      onDraftChange?.(false)
      setExpanded(!collapsible)
      return
    }
    if (result === 'save-failed') {
      return
    }
    setInputError(
      result === 'limit'
        ? t(
            'auto.components.sidebar.WorktreeVisibilitySourceList.limit',
            'Remove a custom location before adding another.'
          )
        : result === 'duplicate-path'
          ? t(
              'auto.components.sidebar.WorktreeVisibilitySourceList.duplicatePath',
              'This location is already listed.'
            )
          : t(
              'auto.components.sidebar.WorktreeVisibilitySourceList.invalidPath',
              'Enter an absolute path for this host.'
            )
    )
  }

  const cancel = (): void => {
    setExpanded(false)
    setRootPath('')
    setInputError(null)
    onDraftChange?.(false)
  }

  const updateRootPath = (value: string): void => {
    setRootPath(value)
    setInputError(null)
    onDraftChange?.(value.length > 0)
  }

  if (!expanded) {
    return (
      <Button
        type="button"
        variant={footer ? 'ghost-muted' : 'ghost'}
        size={footer ? 'xs' : 'sm'}
        disabled={disabled}
        className={footer ? undefined : 'justify-self-start'}
        onClick={() => setExpanded(true)}
      >
        {t('settings.general.worktrees.addFolder', 'Add folder…')}
      </Button>
    )
  }

  if (footer) {
    return (
      <form
        data-add-source-form=""
        className="grid min-w-0 flex-1 gap-1"
        aria-label={t(
          'auto.components.sidebar.WorktreeVisibilitySourceList.addLocation',
          'Add location'
        )}
        onSubmit={(event) => void handleAdd(event)}
        onKeyDown={(event) => {
          // Esc backs out of the field before it can close the dialog.
          if (event.key === 'Escape') {
            event.stopPropagation()
            cancel()
          }
        }}
      >
        <div className="flex items-center gap-2">
          <Input
            variant="code"
            className="h-7"
            value={rootPath}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            aria-label={t(
              'auto.components.sidebar.WorktreeVisibilitySourceList.worktreeRoot',
              'Worktree root'
            )}
            aria-invalid={inputError ? true : undefined}
            aria-describedby={inputError ? 'custom-worktree-root-error' : undefined}
            onChange={(event) => {
              updateRootPath(event.target.value)
            }}
          />
          <Button type="button" variant="ghost" size="xs" onClick={cancel}>
            {t('settings.general.worktrees.cancelAdd', 'Cancel')}
          </Button>
          <Button type="submit" size="xs" disabled={disabled}>
            {t('auto.components.sidebar.WorktreeVisibilitySourceList.add', 'Add')}
          </Button>
        </div>
        {inputError ? (
          <p id="custom-worktree-root-error" role="alert" className="text-xs text-destructive">
            {inputError}
          </p>
        ) : null}
      </form>
    )
  }

  return (
    <form
      className="grid gap-2 border-t border-border bg-background/50 px-2.5 py-2.5"
      aria-label={t(
        'auto.components.sidebar.WorktreeVisibilitySourceList.addLocation',
        'Add location'
      )}
      onSubmit={(event) => void handleAdd(event)}
    >
      <Label htmlFor="custom-worktree-root" className="text-[13px]">
        {t('auto.components.sidebar.WorktreeVisibilitySourceList.worktreeRoot', 'Worktree root')}
      </Label>
      <div className="flex items-center gap-2">
        <Input
          id="custom-worktree-root"
          className="font-mono text-xs"
          value={rootPath}
          autoFocus={compact}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          aria-invalid={inputError ? true : undefined}
          aria-describedby="custom-worktree-root-help"
          onChange={(event) => {
            updateRootPath(event.target.value)
          }}
        />
        <Button type="submit" size="sm" disabled={disabled}>
          {t('auto.components.sidebar.WorktreeVisibilitySourceList.add', 'Add')}
        </Button>
      </div>
      {compact ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="justify-self-start"
          onClick={cancel}
        >
          {t('settings.general.worktrees.cancelAdd', 'Cancel')}
        </Button>
      ) : null}
      <p
        id="custom-worktree-root-help"
        className={`text-[11px] ${inputError ? 'text-destructive' : 'text-muted-foreground'}`}
        role={inputError ? 'alert' : undefined}
      >
        {inputError ??
          t(
            'auto.components.sidebar.WorktreeVisibilitySourceList.rootHelp',
            'Orca will recognize worktrees beneath this folder.'
          )}
      </p>
    </form>
  )
}
