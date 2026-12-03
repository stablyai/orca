import { beforeEach, describe, expect, it, vi } from 'vitest'

const getItem = vi.fn<() => Promise<string | null>>()
const setItem = vi.fn<(_key: string, _value: string) => Promise<void>>()

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem, setItem }
}))

describe('mobile bot-squad-fold-store persistence', () => {
  beforeEach(() => {
    vi.resetModules()
    getItem.mockReset()
    setItem.mockReset()
    setItem.mockResolvedValue(undefined)
  })

  it('merges persisted folds before writing when toggled prior to initial load completion', async () => {
    let resolveLoad!: (value: string | null) => void
    getItem.mockReturnValue(
      new Promise<string | null>((resolve) => {
        resolveLoad = resolve
      })
    )

    const { toggleMobileBotSquadFold } = await import('./bot-squad-fold-store')
    toggleMobileBotSquadFold('host-a', 'sq-new')

    // Write must wait until stored folds have been loaded.
    expect(setItem).not.toHaveBeenCalled()

    resolveLoad(JSON.stringify({ 'host-a/sq-existing': 'folded' }))
    await vi.waitFor(() => expect(setItem).toHaveBeenCalledTimes(1))

    expect(JSON.parse(setItem.mock.calls[0]![1])).toEqual({
      'host-a/sq-existing': 'folded',
      'host-a/sq-new': 'folded'
    })
  })

  it('retries loading after a failed AsyncStorage read instead of caching the failure', async () => {
    getItem
      .mockRejectedValueOnce(new Error('disk busy'))
      .mockResolvedValueOnce(JSON.stringify({ 'host-a/sq-saved': 'folded' }))

    const { toggleMobileBotSquadFold } = await import('./bot-squad-fold-store')
    toggleMobileBotSquadFold('host-a', 'sq-one')
    await vi.waitFor(() => expect(getItem).toHaveBeenCalledTimes(1))
    // Failed read must not overwrite storage with an incomplete map.
    expect(setItem).not.toHaveBeenCalled()

    toggleMobileBotSquadFold('host-a', 'sq-two')
    await vi.waitFor(() => expect(setItem).toHaveBeenCalledTimes(1))
    expect(getItem).toHaveBeenCalledTimes(2)
    expect(JSON.parse(setItem.mock.calls[0]![1])).toEqual({
      'host-a/sq-saved': 'folded',
      'host-a/sq-one': 'folded',
      'host-a/sq-two': 'folded'
    })
  })

  it('idempotently expands a folded squad without re-folding an already-open squad', async () => {
    getItem.mockResolvedValue(JSON.stringify({ 'host-a/sq-team': 'folded' }))

    const { openMobileBotSquadFold } = await import('./bot-squad-fold-store')
    openMobileBotSquadFold('host-a', 'sq-team')
    await vi.waitFor(() => expect(setItem).toHaveBeenCalledTimes(1))
    expect(JSON.parse(setItem.mock.calls[0]![1])).toEqual({ 'host-a/sq-team': 'open' })

    // Calling open again on an already-open squad is a no-op (never toggles back to folded).
    openMobileBotSquadFold('host-a', 'sq-team')
    await Promise.resolve()
    expect(setItem).toHaveBeenCalledTimes(1)
  })

  it('retries persisting an unsaved fold after a failed AsyncStorage write', async () => {
    getItem.mockResolvedValue(JSON.stringify({ 'host-a/sq-team': 'folded' }))
    setItem.mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(undefined)

    const { openMobileBotSquadFold } = await import('./bot-squad-fold-store')
    openMobileBotSquadFold('host-a', 'sq-team')
    await vi.waitFor(() => expect(setItem).toHaveBeenCalledTimes(1))

    // Failed write must not suppress retrying on the next open call.
    openMobileBotSquadFold('host-a', 'sq-team')
    await vi.waitFor(() => expect(setItem).toHaveBeenCalledTimes(2))
    expect(JSON.parse(setItem.mock.calls[1]![1])).toEqual({ 'host-a/sq-team': 'open' })

    // Once persisted, repeat calls remain write-free.
    openMobileBotSquadFold('host-a', 'sq-team')
    await Promise.resolve()
    expect(setItem).toHaveBeenCalledTimes(2)
  })
})
