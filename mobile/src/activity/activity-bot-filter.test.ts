import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const asyncStorage = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn(),
  removeItem: vi.fn()
}))

vi.mock('@react-native-async-storage/async-storage', () => ({ default: asyncStorage }))

import {
  clearActivityBotFilter,
  pruneActivityBotFilter,
  resetActivityBotFilterForTests,
  toggleActivityBotFilter,
  useActivityBotFilter,
  type ActivityBotFilterAuthority
} from './activity-bot-filter'

const STORAGE_KEY = 'orca:activityBotFilter:v1'
const HOST_ONE = 'host-1'
const HOST_TWO = 'host-2'
const ALPHA = `${HOST_ONE}\nlocal\nbot:alpha`
const BETA = `${HOST_TWO}\nlocal\nbot:beta`
const GAMMA = `${HOST_ONE}\nlocal\nbot:gamma`

let latest: readonly string[] = []
let renderer: ReactTestRenderer | null = null
let resolveRead: ((raw: string | null) => void) | null = null

function Probe() {
  latest = useActivityBotFilter()
  return null
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 6; index += 1) {
      await Promise.resolve()
    }
  })
}

async function mountPending(): Promise<void> {
  latest = []
  asyncStorage.getItem.mockReturnValue(
    new Promise<string | null>((resolve) => {
      resolveRead = resolve
    })
  )
  await act(async () => {
    renderer = create(createElement(Probe))
  })
  expect(asyncStorage.getItem).toHaveBeenCalledWith(STORAGE_KEY)
}

async function finishRead(raw: string | null): Promise<void> {
  await act(async () => {
    resolveRead?.(raw)
  })
  await flush()
}

async function mountLoaded(stored: readonly string[]): Promise<void> {
  asyncStorage.getItem.mockResolvedValueOnce(JSON.stringify(stored))
  latest = []
  await act(async () => {
    renderer = create(createElement(Probe))
  })
  await flush()
  expect(latest).toEqual(stored)
}

function authority(
  overrides: Partial<ActivityBotFilterAuthority> = {}
): ActivityBotFilterAuthority {
  return {
    hostCatalogAuthoritative: true,
    pairedHostIds: new Set([HOST_ONE, HOST_TWO]),
    authoritativePlaces: new Set([`${HOST_ONE}\nlocal`, `${HOST_TWO}\nlocal`]),
    authoritativeBotKeys: new Set([ALPHA, BETA]),
    pairedHostByInstallation: new Map(),
    computerPlaces: new Map(),
    ...overrides
  }
}

beforeEach(() => {
  resetActivityBotFilterForTests()
  latest = []
  resolveRead = null
  asyncStorage.getItem.mockReset().mockResolvedValue(null)
  asyncStorage.setItem.mockReset().mockResolvedValue(undefined)
  asyncStorage.removeItem.mockReset().mockResolvedValue(undefined)
})

afterEach(async () => {
  await act(async () => {
    renderer?.unmount()
  })
  renderer = null
})

describe('Activity bot filter store', () => {
  it('replays a toggle made before AsyncStorage returns on top of the stored choice', async () => {
    await mountPending()
    await act(async () => {
      toggleActivityBotFilter(BETA)
    })
    expect(asyncStorage.setItem).not.toHaveBeenCalled()

    await finishRead(JSON.stringify([ALPHA]))
    expect(latest).toEqual([ALPHA, BETA])
    expect(asyncStorage.setItem).toHaveBeenCalledWith(STORAGE_KEY, JSON.stringify([ALPHA, BETA]))
  })

  it('lets an explicit clear before hydration win over the stored choice', async () => {
    await mountPending()
    await act(async () => {
      clearActivityBotFilter()
    })
    await flush()
    expect(latest).toEqual([])
    expect(asyncStorage.removeItem).toHaveBeenCalledWith(STORAGE_KEY)

    await finishRead(JSON.stringify([ALPHA]))
    expect(latest).toEqual([])
    expect(asyncStorage.setItem).not.toHaveBeenCalled()
  })

  it('prunes removed computers and persists the fallback to All bots', async () => {
    await mountLoaded([ALPHA, BETA])
    await act(async () => {
      pruneActivityBotFilter(
        authority({
          pairedHostIds: new Set([HOST_TWO]),
          authoritativePlaces: new Set([`${HOST_TWO}\nlocal`]),
          authoritativeBotKeys: new Set([BETA])
        })
      )
    })
    await flush()
    expect(latest).toEqual([BETA])
    expect(asyncStorage.setItem).toHaveBeenCalledWith(STORAGE_KEY, JSON.stringify([BETA]))

    asyncStorage.setItem.mockClear()
    await act(async () => {
      pruneActivityBotFilter(authority({ pairedHostIds: new Set() }))
    })
    await flush()
    expect(latest).toEqual([])
    expect(asyncStorage.removeItem).toHaveBeenCalledWith(STORAGE_KEY)
    expect(asyncStorage.setItem).not.toHaveBeenCalled()
  })

  it('prunes a bot missing from an online authoritative list only', async () => {
    await mountLoaded([ALPHA, GAMMA])
    await act(async () => {
      pruneActivityBotFilter(
        authority({
          authoritativeBotKeys: new Set([ALPHA])
        })
      )
    })
    await flush()
    expect(latest).toEqual([ALPHA])
    expect(asyncStorage.setItem).toHaveBeenCalledWith(STORAGE_KEY, JSON.stringify([ALPHA]))
  })

  it('remaps a saved relayed key when its computer gains an installation id', async () => {
    const route = `${HOST_ONE}\nrelay-host`
    const oldKey = `${route}\nbot:alpha`
    const newKey = 'install:inst-1\nbot:alpha'
    await mountLoaded([oldKey])
    await act(async () => {
      pruneActivityBotFilter(
        authority({
          pairedHostIds: new Set([HOST_ONE]),
          authoritativePlaces: new Set(['install:inst-1']),
          authoritativeBotKeys: new Set([newKey]),
          pairedHostByInstallation: new Map([['inst-1', HOST_ONE]]),
          computerPlaces: new Map([[route, 'install:inst-1']])
        })
      )
    })
    await flush()
    expect(latest).toEqual([newKey])
    expect(asyncStorage.setItem).toHaveBeenCalledWith(STORAGE_KEY, JSON.stringify([newKey]))
  })

  it('keeps selections while the host catalog or bot list is not authoritative', async () => {
    await mountLoaded([ALPHA, GAMMA])
    await act(async () => {
      pruneActivityBotFilter(
        authority({
          hostCatalogAuthoritative: false,
          pairedHostIds: new Set(),
          authoritativePlaces: new Set(),
          authoritativeBotKeys: new Set()
        })
      )
    })
    await act(async () => {
      pruneActivityBotFilter(
        authority({
          authoritativePlaces: new Set(),
          authoritativeBotKeys: new Set()
        })
      )
    })
    await flush()
    expect(latest).toEqual([ALPHA, GAMMA])
    expect(asyncStorage.setItem).not.toHaveBeenCalled()
    expect(asyncStorage.removeItem).not.toHaveBeenCalled()
  })

  it('resolves install-prefixed keys through the installation map', async () => {
    const relayed = 'install:inst-1\nbot:alpha'
    await mountLoaded([relayed])
    await act(async () => {
      pruneActivityBotFilter(
        authority({
          pairedHostIds: new Set([HOST_TWO]),
          authoritativePlaces: new Set(),
          authoritativeBotKeys: new Set(),
          pairedHostByInstallation: new Map([['inst-1', HOST_ONE]])
        })
      )
    })
    await flush()
    expect(latest).toEqual([])
    expect(asyncStorage.removeItem).toHaveBeenCalledWith(STORAGE_KEY)
  })

  it('prunes an install-prefixed key when the only relayed computer was removed', async () => {
    const relayed = 'install:inst-1\nbot:alpha'
    await mountLoaded([relayed])
    await act(async () => {
      pruneActivityBotFilter(
        authority({
          pairedHostIds: new Set(),
          authoritativePlaces: new Set(),
          authoritativeBotKeys: new Set(),
          pairedHostByInstallation: new Map()
        })
      )
    })
    await flush()
    expect(latest).toEqual([])
    expect(asyncStorage.removeItem).toHaveBeenCalledWith(STORAGE_KEY)
    expect(asyncStorage.setItem).not.toHaveBeenCalled()
  })

  it('keeps a relayed install key until its own authoritative list loads and then prunes it', async () => {
    const relayed = 'install:inst-B\nbot:b1'
    await mountLoaded([relayed])
    const computerA = authority({
      pairedHostIds: new Set([HOST_ONE]),
      authoritativePlaces: new Set(),
      authoritativeBotKeys: new Set(),
      pairedHostByInstallation: new Map([['inst-A', HOST_ONE]])
    })

    await act(async () => {
      pruneActivityBotFilter(computerA)
    })
    await flush()
    expect(latest).toEqual([relayed])

    await act(async () => {
      pruneActivityBotFilter({
        ...computerA,
        authoritativePlaces: new Set(['install:inst-B']),
        authoritativeBotKeys: new Set([relayed])
      })
    })
    await flush()
    expect(latest).toEqual([relayed])
    expect(asyncStorage.setItem).not.toHaveBeenCalled()
    expect(asyncStorage.removeItem).not.toHaveBeenCalled()

    await act(async () => {
      pruneActivityBotFilter({
        ...computerA,
        authoritativePlaces: new Set(['install:inst-B']),
        authoritativeBotKeys: new Set()
      })
    })
    await flush()
    expect(latest).toEqual([])
    expect(asyncStorage.removeItem).toHaveBeenCalledWith(STORAGE_KEY)
  })

  it('retries a failed read and merges a queued toggle without overwriting stored keys', async () => {
    asyncStorage.getItem.mockRejectedValueOnce(new Error('temporary read failure'))
    let resolveRetry!: (raw: string | null) => void
    asyncStorage.getItem.mockReturnValueOnce(
      new Promise<string | null>((resolve) => {
        resolveRetry = resolve
      })
    )
    latest = []
    await act(async () => {
      renderer = create(createElement(Probe))
    })
    await flush()
    expect(asyncStorage.getItem).toHaveBeenCalledTimes(1)
    expect(latest).toEqual([])

    await act(async () => {
      toggleActivityBotFilter(BETA)
    })
    expect(latest).toEqual([BETA])
    expect(asyncStorage.getItem).toHaveBeenCalledTimes(2)
    expect(asyncStorage.setItem).not.toHaveBeenCalled()

    await act(async () => {
      resolveRetry(JSON.stringify([ALPHA]))
    })
    await flush()
    expect(latest).toEqual([ALPHA, BETA])
    expect(asyncStorage.setItem).toHaveBeenCalledTimes(1)
    expect(asyncStorage.setItem).toHaveBeenCalledWith(STORAGE_KEY, JSON.stringify([ALPHA, BETA]))
  })

  it('keeps an explicit clear after a failed read and ignores a later retry result', async () => {
    asyncStorage.getItem.mockRejectedValueOnce(new Error('temporary read failure'))
    let resolveRetry!: (raw: string | null) => void
    asyncStorage.getItem.mockReturnValueOnce(
      new Promise<string | null>((resolve) => {
        resolveRetry = resolve
      })
    )
    latest = []
    await act(async () => {
      renderer = create(createElement(Probe))
    })
    await flush()
    await act(async () => {
      toggleActivityBotFilter(BETA)
    })
    expect(asyncStorage.getItem).toHaveBeenCalledTimes(2)

    await act(async () => {
      clearActivityBotFilter()
    })
    await flush()
    expect(latest).toEqual([])
    expect(asyncStorage.removeItem).toHaveBeenCalledWith(STORAGE_KEY)
    expect(asyncStorage.setItem).not.toHaveBeenCalled()

    await act(async () => {
      resolveRetry(JSON.stringify([ALPHA]))
    })
    await flush()
    expect(latest).toEqual([])
    expect(asyncStorage.setItem).not.toHaveBeenCalled()
  })
})
