import type React from 'react'

export function getWorktreeOptionId(rowKey: string): string {
  return `worktree-list-option-${encodeURIComponent(rowKey)}`
}

export function getMountedWorktreeOptions(
  worktreeId: string,
  root?: ParentNode | null
): HTMLElement[] {
  const scope = root ?? document
  const result: HTMLElement[] = []
  scope.querySelectorAll<HTMLElement>('[data-worktree-id]').forEach((element) => {
    if (element.dataset.worktreeId === worktreeId) {
      result.push(element)
    }
  })
  return result
}

export function getMountedWorktreeOptionsById(
  worktreeIds: readonly string[],
  root: ParentNode
): Map<string, HTMLElement[]> {
  const requested = new Set(worktreeIds)
  const result = new Map<string, HTMLElement[]>()
  if (requested.size === 0) {
    return result
  }
  root.querySelectorAll<HTMLElement>('[data-worktree-id]').forEach((element) => {
    const id = element.dataset.worktreeId
    if (id === undefined || !requested.has(id)) {
      return
    }
    const options = result.get(id)
    if (options) {
      options.push(element)
    } else {
      result.set(id, [element])
    }
  })
  return result
}

/** The card that opens with the row; a thread's row can hold one for each tab. */
function primaryCardSurface(option: HTMLElement): HTMLElement | null {
  return (
    option.querySelector<HTMLElement>('[data-option-press-target]') ??
    option.querySelector<HTMLElement>('[data-front-tab-card] [data-worktree-card-surface]') ??
    option.querySelector<HTMLElement>('[data-worktree-card-surface]')
  )
}

export function markSidebarWorktreeActiveImmediately(
  worktreeId: string,
  primaryRowKey?: string
): void {
  const sidebar = document.querySelector<HTMLElement>('[data-worktree-sidebar]')
  const matchingIdOptions = getMountedWorktreeOptions(worktreeId, sidebar)
  const primaryOption = primaryRowKey
    ? matchingIdOptions.find((option) => option.dataset.worktreeRowKey === primaryRowKey)
    : matchingIdOptions[0]
  const primaryHostIdentity = primaryOption?.dataset.worktreeHostIdentity
  const nextOptions = primaryHostIdentity
    ? matchingIdOptions.filter(
        (option) => option.dataset.worktreeHostIdentity === primaryHostIdentity
      )
    : matchingIdOptions
  const nextOption = nextOptions[0]
  if (!nextOption) {
    return
  }

  sidebar
    ?.querySelectorAll<HTMLElement>('[role="option"][aria-current="page"]')
    .forEach((option) => option.removeAttribute('aria-current'))

  for (const option of nextOptions) {
    option.setAttribute('aria-current', 'page')
  }
  sidebar
    ?.querySelectorAll<HTMLElement>('[data-worktree-card-surface][data-worktree-card-active]')
    .forEach((surface) => {
      if (!nextOptions.some((option) => option.contains(surface))) {
        surface.removeAttribute('data-worktree-card-active')
      }
    })
  for (const option of nextOptions) {
    if (option.querySelector('[data-shared-home-thread]')) {
      continue
    }
    const activeSurfaceVariant =
      primaryRowKey !== undefined
        ? option.dataset.worktreeRowKey === primaryRowKey
          ? 'primary'
          : 'secondary'
        : option === nextOption
          ? 'primary'
          : 'secondary'
    const surface = option.matches('[data-worktree-card-surface]')
      ? option
      : primaryCardSurface(option)
    surface?.setAttribute('data-worktree-card-active', activeSurfaceVariant)
  }
}

// Why: assistive tools (e.g. Homerow) press the option itself, and that click never reaches the card's activation handler.
export function forwardOptionPressToCardSurface(event: React.MouseEvent<HTMLElement>): void {
  if (event.target !== event.currentTarget) {
    return
  }
  const { altKey, ctrlKey, metaKey, shiftKey } = event
  primaryCardSurface(event.currentTarget)?.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      altKey,
      ctrlKey,
      metaKey,
      shiftKey
    })
  )
}
