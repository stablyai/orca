import { useEffect, useRef, useState } from 'react'
import { Pencil, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { SessionOptionSelectChoice } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  MODEL_SHORTCUT_LABEL_LIMIT,
  MODEL_SHORTCUT_LIMIT,
  type ModelShortcut
} from './native-chat-model-shortcuts'

type ShortcutButtonsProps = {
  shortcuts: readonly ModelShortcut[]
  choices: readonly SessionOptionSelectChoice[]
  currentModelId?: string
  canSetModel: boolean
  onApply: (modelId: string) => void
}

export function NativeChatModelShortcutButtons({
  shortcuts,
  choices,
  currentModelId,
  canSetModel,
  onApply
}: ShortcutButtonsProps): React.JSX.Element | null {
  if (shortcuts.length === 0) {
    return null
  }
  return (
    <div className="flex items-center gap-0.5">
      {shortcuts.map(({ modelId, label }) => {
        const choice = choices.find((item) => item.value === modelId)
        return (
          <Button
            key={modelId}
            type="button"
            variant={currentModelId === modelId ? 'secondary' : 'ghost'}
            size="xs"
            className="max-w-22"
            aria-pressed={currentModelId === modelId}
            disabled={!canSetModel || !choice}
            onClick={() => onApply(modelId)}
          >
            <span className="truncate">{label}</span>
          </Button>
        )
      })}
    </div>
  )
}

export function NativeChatModelShortcutSettings({
  shortcuts,
  choices,
  currentModelId,
  canSetModel,
  onApply,
  onUpdate
}: ShortcutButtonsProps & {
  onUpdate: (modelId: string, label: string | null) => boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const [editing, setEditing] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  const [saveFailed, setSaveFailed] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const edit = (modelId: string, name: string): void => {
    setEditing(modelId)
    setLabel(name)
    setSaveFailed(false)
  }
  useEffect(() => {
    if (editing) {
      input.current?.focus()
    }
  }, [editing])
  const currentChoice = choices.find((choice) => choice.value === currentModelId)
  const canAdd =
    currentChoice &&
    shortcuts.length < MODEL_SHORTCUT_LIMIT &&
    !shortcuts.some((shortcut) => shortcut.modelId === currentChoice.value)
  if (!canAdd && shortcuts.length === 0) {
    return null
  }
  const heading = t('components.native-chat.composer.modelShortcuts', 'Model shortcuts')
  const labelTitle = t('components.native-chat.composer.modelShortcutName', 'Shortcut name')
  const editingChoice = choices.find((choice) => choice.value === editing)
  const update = (modelId: string, name: string | null): void => {
    const saved = onUpdate(modelId, name)
    setSaveFailed(!saved)
    if (saved) {
      setEditing(null)
    }
  }
  return (
    <div className="space-y-1 border-t p-2">
      <div className="px-1 text-xs text-muted-foreground">{heading}</div>
      {shortcuts.map((shortcut) => {
        const choice = choices.find((item) => item.value === shortcut.modelId)
        return (
          <div key={shortcut.modelId} className="flex items-center gap-1">
            <Button
              type="button"
              variant={currentModelId === shortcut.modelId ? 'secondary' : 'ghost'}
              size="xs"
              className="min-w-0 flex-1 justify-start"
              disabled={!canSetModel || !choice}
              onClick={() => onApply(shortcut.modelId)}
            >
              <span className="truncate">{shortcut.label}</span>
              <span className="truncate text-muted-foreground">
                {choice?.label ?? shortcut.modelId}
              </span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t('components.native-chat.composer.editModelShortcut', 'Edit {{name}}', {
                name: shortcut.label
              })}
              onClick={() => edit(shortcut.modelId, shortcut.label)}
            >
              <Pencil className="size-3.5" />
            </Button>
          </div>
        )
      })}
      {editing ? (
        <form
          className="space-y-1 px-1 py-1"
          onSubmit={(event) => {
            event.preventDefault()
            if (label.trim()) {
              update(editing, label.trim())
            }
          }}
        >
          <label className="block space-y-1 text-xs">
            <span>
              {labelTitle} · {editingChoice?.label ?? editing}
            </span>
            <Input
              ref={input}
              density="compact"
              value={label}
              maxLength={MODEL_SHORTCUT_LABEL_LIMIT}
              onChange={(event) => setLabel(event.currentTarget.value)}
            />
          </label>
          <div className="flex flex-wrap items-center justify-end gap-1">
            {shortcuts.some((shortcut) => shortcut.modelId === editing) ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="mr-auto"
                onClick={() => update(editing, null)}
              >
                {t('components.native-chat.composer.removeModelShortcut', 'Remove shortcut')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                setEditing(null)
                setSaveFailed(false)
              }}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" size="xs" disabled={!label.trim()}>
              {t('components.native-chat.composer.saveModelShortcut', 'Save shortcut')}
            </Button>
          </div>
          {saveFailed ? (
            <p role="alert" className="text-xs text-destructive">
              {t(
                'components.native-chat.composer.modelShortcutSaveFailed',
                'Could not save model shortcuts.'
              )}
            </p>
          ) : null}
        </form>
      ) : canAdd ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => edit(currentChoice.value, '')}
        >
          <Plus className="size-3.5" />
          {t('components.native-chat.composer.addModelShortcut', 'Add shortcut for {{model}}', {
            model: currentChoice.label
          })}
        </Button>
      ) : null}
    </div>
  )
}
