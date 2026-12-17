import { describe, expect, it, vi } from 'vitest'
import { ResourceSessionInventoryCache } from './resource-session-inventory-cache'

describe('a session listing a terminal change outdated', () => {
  it('reads again instead of reporting the daemon as unavailable', async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          "Error invoking remote method 'pty:listSessions': Error: Terminal session owner could not be verified: stale inventory"
        )
      )
      .mockResolvedValueOnce([{ id: 'shell-a', cwd: '/a', title: 'zsh' }])
    const cache = new ResourceSessionInventoryCache(list, false)
    const errors: boolean[] = []
    const rereading: boolean[] = []
    cache.subscribe(() => {
      errors.push(cache.getSnapshot().sessionsError)
      rereading.push(cache.getSnapshot().rereading)
    })

    cache.setActive(true)
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(cache.getSnapshot().loading).toBe(false))

    expect(errors).not.toContain(true)
    // Actions on the old list stay off until the new one arrives.
    expect(rereading).toContain(true)
    expect(cache.getSnapshot().rereading).toBe(false)
    expect(cache.getSnapshot().observedAt).not.toBeNull()
  })

  it('reports the list as stale once terminals keep changing through every read', async () => {
    const list = vi
      .fn()
      .mockRejectedValue(new Error('Terminal session owner could not be verified: stale inventory'))
    const cache = new ResourceSessionInventoryCache(list, false)

    cache.setActive(true)
    await vi.waitFor(() => expect(cache.getSnapshot().sessionsError).toBe(true))
    expect(list).toHaveBeenCalledTimes(4)
  })

  it('starts the outdated count over when the panel reopens', async () => {
    const outdated = new Error('Terminal session owner could not be verified: stale inventory')
    let rejectThird: (error: Error) => void = () => {}
    const list = vi
      .fn()
      .mockRejectedValueOnce(outdated)
      .mockRejectedValueOnce(outdated)
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectThird = reject
          })
      )
    const cache = new ResourceSessionInventoryCache(list, false)
    cache.setActive(true)
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(3))
    cache.setActive(false)
    rejectThird(outdated)
    await vi.waitFor(() => expect(cache.getSnapshot().loading).toBe(false))
    list
      .mockRejectedValueOnce(outdated)
      .mockRejectedValueOnce(outdated)
      .mockResolvedValueOnce([{ id: 'shell-a', cwd: '/a', title: 'zsh' }])

    cache.setActive(true)
    await vi.waitFor(() => expect(cache.getSnapshot().observedAt).not.toBeNull())

    expect(cache.getSnapshot().sessionsError).toBe(false)
  })
})

it('publishes fresh default rows while retaining unknown Rex rows without removal authority', async () => {
  const rex = {
    id: 'repo::/test@@rex-example',
    cwd: '/test',
    title: 'Rex',
    agentOwnership: 'unknown'
  }
  const oldDefault = { id: 'old', cwd: '/test', title: 'old', agentOwnership: 'absent' }
  const newDefault = { ...oldDefault, id: 'new' }
  const list = vi
    .fn()
    .mockResolvedValueOnce({ sessions: [rex, oldDefault] })
    .mockResolvedValueOnce({ sessions: [newDefault], rexInventoryUnavailable: true })
    .mockResolvedValueOnce({ sessions: [newDefault] })
  const cache = new ResourceSessionInventoryCache(list, true)
  const removed = vi.fn()
  const unsubscribe = cache.subscribeRemoval(removed, () => true)
  const rexKey = JSON.stringify([rex.id, null])
  const newKey = JSON.stringify([newDefault.id, null])
  try {
    cache.setActive(true)
    await vi.waitFor(() => expect(cache.hasSession(rexKey)).toBe(true))
    await cache.refresh()
    await vi.waitFor(() => expect(cache.hasSession(newKey)).toBe(true))
    expect(cache.hasSession(rexKey)).toBe(true)
    expect(removed).not.toHaveBeenCalledWith(rexKey)
    cache.clearError()
    expect(cache.getSnapshot().sessionsError).toBe(true)
    await cache.refresh()
    await vi.waitFor(() => expect(cache.getSnapshot().sessionsError).toBe(false))
    expect(removed).toHaveBeenCalledWith(rexKey)
  } finally {
    unsubscribe()
    cache.dispose()
  }
})
