import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ openHome: vi.fn(), error: vi.fn() }))

vi.mock('@/lib/bot-catalog', () => ({ openBotHomeTab: mocks.openHome }))
vi.mock('sonner', () => ({ toast: { error: mocks.error } }))
vi.mock('./bot-presentation', () => ({ botErrorMessage: () => 'Could not open Home.' }))

import { openBotFromSidebar } from './bot-sidebar-open'

const bot = { id: 'bot-1' } as never

describe('openBotFromSidebar', () => {
  beforeEach(() => vi.clearAllMocks())

  it('waits for the current Home chat before revealing sidebar state', async () => {
    let finish = (_opened: boolean): void => {}
    mocks.openHome.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        finish = resolve
      })
    )
    const revealed = vi.fn()
    const opening = openBotFromSidebar(bot, revealed)

    expect(revealed).not.toHaveBeenCalled()
    finish(true)

    await expect(opening).resolves.toBe(true)
    expect(mocks.openHome).toHaveBeenCalledWith(bot)
    expect(revealed).toHaveBeenCalledOnce()
  })

  it('does not reveal a stale thread selection when Home cannot open', async () => {
    mocks.openHome.mockResolvedValueOnce(false)
    const revealed = vi.fn()

    await expect(openBotFromSidebar(bot, revealed)).resolves.toBe(false)

    expect(revealed).not.toHaveBeenCalled()
  })
})
