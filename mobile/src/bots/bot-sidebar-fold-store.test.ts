import { beforeEach, describe, expect, it, vi } from 'vitest'

const getItem = vi.fn<() => Promise<string | null>>()
const setItem = vi.fn<(_key: string, _value: string) => Promise<void>>()

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem, setItem }
}))

describe('mobile Bot sidebar fold persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    getItem.mockReset()
    setItem.mockReset()
    setItem.mockResolvedValue(undefined)
  })

  it('merges stored folds before writing a toggle made during hydration', async () => {
    let resolveLoad!: (value: string | null) => void
    getItem.mockReturnValue(
      new Promise<string | null>((resolve) => {
        resolveLoad = resolve
      })
    )

    const { toggleMobileBotSidebarFold } = await import('./bot-sidebar-fold-store')
    toggleMobileBotSidebarFold('host-a', 'bot-folder:new')
    expect(setItem).not.toHaveBeenCalled()

    resolveLoad(
      JSON.stringify({
        'host-a/bot-folder:saved': 'folded',
        'host-b/bot-group:local/room': 'folded'
      })
    )
    await vi.waitFor(() => expect(setItem).toHaveBeenCalledTimes(1))
    expect(JSON.parse(setItem.mock.calls[0]![1])).toEqual({
      'host-a/bot-folder:saved': 'folded',
      'host-b/bot-group:local/room': 'folded',
      'host-a/bot-folder:new': 'folded'
    })
  })

  it('retries a failed read without overwriting stored folds with a partial map', async () => {
    getItem
      .mockRejectedValueOnce(new Error('disk busy'))
      .mockResolvedValueOnce(JSON.stringify({ 'host-a/bot-folder:saved': 'folded' }))

    const { toggleMobileBotSidebarFold } = await import('./bot-sidebar-fold-store')
    toggleMobileBotSidebarFold('host-a', 'bot-folder:one')
    await vi.waitFor(() => expect(getItem).toHaveBeenCalledTimes(1))
    expect(setItem).not.toHaveBeenCalled()

    toggleMobileBotSidebarFold('host-a', 'bot-group:local/two')
    await vi.waitFor(() => expect(setItem).toHaveBeenCalledTimes(1))
    expect(getItem).toHaveBeenCalledTimes(2)
    expect(JSON.parse(setItem.mock.calls[0]![1])).toEqual({
      'host-a/bot-folder:saved': 'folded',
      'host-a/bot-folder:one': 'folded',
      'host-a/bot-group:local/two': 'folded'
    })
  })

  it('opens a stored folded folder once, then leaves it alone', async () => {
    getItem.mockResolvedValue(JSON.stringify({ 'host-a/bot-folder:work': 'folded' }))

    const { openMobileBotSidebarFold } = await import('./bot-sidebar-fold-store')
    openMobileBotSidebarFold('host-a', 'bot-folder:work')
    await vi.waitFor(() => expect(setItem).toHaveBeenCalledTimes(1))
    expect(JSON.parse(setItem.mock.calls[0]![1])).toEqual({
      'host-a/bot-folder:work': 'open'
    })

    openMobileBotSidebarFold('host-a', 'bot-folder:work')
    await Promise.resolve()
    expect(setItem).toHaveBeenCalledTimes(1)
  })
})
