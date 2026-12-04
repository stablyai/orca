import { useState } from 'react'

/** One opening of the picker, asked for by a slash command. */
export type NativeChatOptionPickerRequest = {
  id: string
  /** Drops the request once the picker has seen it, whether or not it could open. */
  consume: () => void
}

/**
 * The option a slash command asked for, focused in place of the search by that opening only. A
 * request opens the picker, and its opening focuses the option once.
 */
export function useOptionPickerRequest(
  request: NativeChatOptionPickerRequest | null,
  /** False: the request is seen and dropped without opening. */
  canOpen: boolean,
  modelId: string,
  setOpen: (open: boolean) => void
): [string | null, (id: string | null) => void] {
  const [seenRequest, setSeenRequest] = useState<NativeChatOptionPickerRequest | null>(null)
  const [requestedOptionId, setRequestedOptionId] = useState<string | null>(null)
  if (request !== seenRequest) {
    setSeenRequest(request)
    if (request && canOpen) {
      setOpen(true)
      setRequestedOptionId(request.id === modelId ? null : request.id)
    }
  }
  return [requestedOptionId, setRequestedOptionId]
}

/** The requested option's control to focus: its checked choice, else its first enabled button. */
export function requestedOptionControl(root: ParentNode, optionId: string): HTMLElement | null {
  const row = root.querySelector(`[data-option-id="${CSS.escape(optionId)}"]`)
  return (
    row?.querySelector<HTMLElement>('[role="slider"]:not([aria-disabled])') ??
    row?.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') ??
    row?.querySelector<HTMLElement>('button:not(:disabled)') ??
    null
  )
}

/** Where the picker's focus lands as it opens: a requested option, else the switcher's search. */
export function focusOptionPickerOnOpen(
  event: Event,
  switcher: boolean,
  requestedOptionId: string | null,
  clearRequest: () => void
): void {
  const content = event.currentTarget
  clearRequest()
  if (!(content instanceof HTMLElement)) {
    return
  }
  const control = requestedOptionId ? requestedOptionControl(content, requestedOptionId) : null
  const target = control ?? (switcher ? content.querySelector<HTMLElement>('[cmdk-input]') : null)
  if (target) {
    event.preventDefault()
    target.focus(control ? undefined : { preventScroll: true })
  }
}
