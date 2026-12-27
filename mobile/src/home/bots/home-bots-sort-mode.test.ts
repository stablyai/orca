// A Sort choice saved just before Home remounts must show once the save lands, not the value read before it.
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'

const stored = new Map<string, string>()
let releaseWrite: () => void = () => {}
let writeGate = new Promise<void>((resolve) => {
  releaseWrite = resolve
})
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => stored.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      await writeGate
      stored.set(key, value)
    }
  }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import type { HomeBots } from './home-bot-rows'
import { useHomeBotsOrder } from './home-bots-sort-mode'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only folderSource and sortByByComputer are read.
const bots = {
  rows: [],
  folderSource: { routes: [], rows: [], hostNames: new Map() },
  sortByByComputer: {}
} as unknown as HomeBots

let latest: ReturnType<typeof useHomeBotsOrder> | undefined
function Probe() {
  latest = useHomeBotsOrder(bots)
  return null
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

it('shows a Sort choice saved before a remount once the save lands', async () => {
  stored.set('orca:homeBotsSortMode', 'recent')
  const first = create(createElement(Probe))
  await act(settle)
  await act(async () => latest?.setSortMode('name'))
  first.unmount()
  create(createElement(Probe))
  await act(settle)
  releaseWrite()
  await act(settle)
  expect(latest?.sortMode).toBe('name')
})
