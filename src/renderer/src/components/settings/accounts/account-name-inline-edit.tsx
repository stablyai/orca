import { useRef, useState } from 'react'
import { MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useBlurSaveOnUnmount } from '@/lib/text-input/focus/use-blur-save-on-unmount'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { Input } from '../../ui/input'

function returnFocusToCard(input: HTMLInputElement): void {
  const card = input.closest('[data-account-card]')
  if (!card) {
    return
  }
  requestAnimationFrame(() => {
    if (!card.isConnected) {
      return
    }
    const active = document.activeElement
    if (!active || active === document.body) {
      card.querySelector<HTMLElement>('[data-account-card-primary]')?.focus({ preventScroll: true })
    }
  })
}

function stopEvent(event: React.SyntheticEvent): void {
  event.stopPropagation()
}

/** Mounted only while an account row is renaming, so each edit starts fresh and commits at most once. */
export function AccountNameInlineEdit({
  displayName,
  fallbackLabel,
  onSave,
  onCancel,
  t = translate
}: {
  displayName: string | null
  fallbackLabel: string
  onSave: (displayName: string) => void
  onCancel: () => void
  t?: Translate
}): React.JSX.Element {
  const [value, setValue] = useState(displayName ?? '')
  // Snapshot the name at edit start so an untouched draft cannot overwrite another window's rename.
  const [initialName] = useState(() => (displayName ?? '').trim())
  const focusedRef = useRef(false)
  // Enter and Escape unmount the input; the resulting blur must not commit again.
  const settledRef = useRef(false)

  const commit = (): void => {
    if (settledRef.current) {
      return
    }
    settledRef.current = true
    const next = value.trim()
    const current = (displayName ?? '').trim()
    if (next === initialName || next === current) {
      onCancel()
      return
    }
    onSave(next)
  }

  // StrictMode simulates an unmount right after mount before any edit; skip unchanged drafts so
  // editing does not immediately cancel itself in dev builds.
  const commitDirtyOnUnmount = (): void => {
    if (settledRef.current) {
      return
    }
    const next = value.trim()
    const current = (displayName ?? '').trim()
    if (next === initialName || next === current) {
      return
    }
    settledRef.current = true
    onSave(next)
  }

  useBlurSaveOnUnmount(() => !settledRef.current, commitDirtyOnUnmount)

  const handleInputRef = (input: HTMLInputElement | null): void => {
    if (!input || focusedRef.current) {
      return
    }
    focusedRef.current = true
    input.focus()
    input.select()
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    event.stopPropagation()
    if (isImeCompositionKeyDown(event)) {
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      returnFocusToCard(event.currentTarget)
      commit()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      settledRef.current = true
      returnFocusToCard(event.currentTarget)
      onCancel()
    }
  }

  return (
    <span
      className="-mx-1 grid min-w-[120px] max-w-[calc(100%+0.5rem)] rounded-sm bg-input/30 px-1 outline outline-1 outline-ring ring-[3px] ring-ring/50"
      onClick={stopEvent}
      onDoubleClick={stopEvent}
      onPointerDown={stopEvent}
    >
      <span aria-hidden className="invisible col-start-1 row-start-1 truncate whitespace-pre pr-5">
        {value || fallbackLabel}
      </span>
      <Input
        ref={handleInputRef}
        value={value}
        maxLength={MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH}
        placeholder={fallbackLabel}
        spellCheck={false}
        autoComplete="off"
        style={{ font: 'inherit' }}
        aria-label={t('accounts.rename.inputLabel', 'Account name')}
        onChange={(event) => setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={handleKeyDown}
        surface="inline"
        className="col-start-1 row-start-1"
      />
    </span>
  )
}
