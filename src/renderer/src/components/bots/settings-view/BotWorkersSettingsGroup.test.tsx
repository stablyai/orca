// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { BotWorkersSettingsGroup } from './BotWorkersSettingsGroup'

const listeners = vi.hoisted(() => ({
  botsChanged: new Set<() => void>(),
  callRpc: vi.fn()
}))

vi.mock('@/lib/bots-changed-window-event', () => ({
  onBotsChanged: (cb: () => void) => {
    listeners.botsChanged.add(cb)
    return () => {
      listeners.botsChanged.delete(cb)
    }
  }
}))

vi.mock('@/lib/window-activity/window-visibility-interval', () => ({
  installWindowVisibilityInterval: () => () => {}
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => listeners.callRpc(...args)
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BotWorkersSettingsGroup reads only id, hostId, and maxConcurrentWorkers.
const bot = { id: 'docs', name: 'Docs', hostId: 'local', maxConcurrentWorkers: 2 } as Bot

afterEach(() => {
  cleanup()
  listeners.botsChanged.clear()
  listeners.callRpc.mockReset()
})

describe('BotWorkersSettingsGroup', () => {
  it('queues a follow-up refresh when a bots-changed event arrives while bots.work.list is in flight', async () => {
    let resolveFirst!: (value: unknown) => void
    listeners.callRpc
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockResolvedValueOnce({
        items: [],
        workerConcurrency: { active: 2, limit: 2 }
      })

    render(<BotWorkersSettingsGroup bot={bot} update={vi.fn().mockResolvedValue(bot)} />)
    expect(listeners.callRpc).toHaveBeenCalledTimes(1)

    // Fire a bots-changed event while the initial RPC is still pending.
    for (const cb of listeners.botsChanged) {
      cb()
    }
    expect(listeners.callRpc).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveFirst({ items: [], workerConcurrency: { active: 1, limit: 2 } })
    })

    await waitFor(() => {
      expect(listeners.callRpc).toHaveBeenCalledTimes(2)
      expect(screen.getByText('2 of 2 active')).toBeTruthy()
    })
  })
})
