import type { KeyboardEvent } from 'react'
import type { StepEffort } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import { isTypedCharacterKey } from '../launch-picker/use-agent-launch-picker-typed-query'

export function handleModelPickerKey(
  event: KeyboardEvent,
  {
    query,
    search,
    focusSearch,
    onClose,
    keyboardNavigation,
    stepEffort,
    onStep
  }: {
    query: string
    search: (next: string) => void
    focusSearch: () => void
    onClose: () => void
    keyboardNavigation: boolean
    stepEffort: StepEffort | null
    onStep: () => void
  }
): void {
  const { target } = event
  if (
    (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
    !event.defaultPrevented &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    target instanceof HTMLInputElement &&
    target.matches('[cmdk-input]') &&
    (!target.value || keyboardNavigation) &&
    stepEffort?.(event.key === 'ArrowRight' ? 1 : -1)
  ) {
    event.preventDefault()
    onStep()
  } else if (event.key === 'Escape' && query) {
    search('')
    focusSearch()
  } else if (
    event.key === 'Enter' &&
    target instanceof HTMLElement &&
    target.matches('[role="slider"]')
  ) {
    event.preventDefault()
    onClose()
  } else if (
    !(target instanceof HTMLInputElement) &&
    isTypedCharacterKey(event) &&
    /\S/.test(event.key)
  ) {
    event.preventDefault()
    search(query + event.key)
    focusSearch()
  }
}

/** False inside a menu the card opened, whose keys only bubble through here. */
export function ownsModelPickerKey(
  target: EventTarget,
  root: HTMLElement | null,
  panel: HTMLElement | null
): boolean {
  return (
    target instanceof Node &&
    Boolean(
      root?.contains(target) ||
      // A click on the card's text focuses its popover, around the card.
      panel?.closest('[data-slot="popover-content"]')?.contains(target)
    )
  )
}
