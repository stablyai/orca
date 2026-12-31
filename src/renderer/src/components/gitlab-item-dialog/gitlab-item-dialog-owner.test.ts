import { expect, it } from 'vitest'
import { createGitLabDialogOwner } from './use-gitlab-item-dialog-state'

it.each([null, 'B'])(
  'allows a late write to refresh but not edit A after returning via %s',
  (away) => {
    const mountedRef = { current: true }
    const dialog = createGitLabDialogOwner('A', mountedRef)
    const pending = dialog.claim()

    dialog.commit('A')
    expect(pending.ownsSession()).toBe(true)

    dialog.commit(away)
    expect(pending.stillOnSameItem()).toBe(false)

    dialog.commit('A')
    expect(pending.ownsSession()).toBe(false)
    expect(pending.stillOnSameItem()).toBe(true)

    const reopened = dialog.claim()
    expect(reopened.ownsSession()).toBe(true)
    mountedRef.current = false
    expect(reopened.ownsSession()).toBe(false)
    expect(pending.stillOnSameItem()).toBe(false)
  }
)
