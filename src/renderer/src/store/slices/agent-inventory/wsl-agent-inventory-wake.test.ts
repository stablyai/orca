import { beforeEach, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import type { AppState } from '../../types'
import { createLocalDetectedAgentState } from './local-detected-agent-state'

vi.mock('@/app-shell/platform/renderer-app-platform', () => ({
  getRendererAppPlatform: () => 'win32'
}))

const sent: { wake: boolean; settle: () => void }[] = []

// Main's rule: a check without the wake flag is refused while the distro is stopped.
function answer(args: { wakeWslDistro?: boolean }) {
  const wake = args.wakeWslDistro === true
  return new Promise<string[]>((resolve, reject) => {
    sent.push({
      wake,
      settle: () => (wake ? resolve(['claude']) : reject(new Error('WSL_DISTRO_STOPPED')))
    })
  })
}

function createSlice() {
  return createStore<AppState>()(
    (set, get, store) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slice reads only these fields when no workspace is open.
      ({
        repos: [],
        projects: [],
        settings: { localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' } },
        ...createLocalDetectedAgentState(set, get, store)
      }) as unknown as AppState
  ).getState()
}

beforeEach(() => {
  sent.length = 0
  vi.stubGlobal('window', {
    api: {
      preflight: {
        detectAgents: answer,
        refreshAgents: (args: { wakeWslDistro?: boolean }) =>
          answer(args).then((agents) => ({ agents }))
      }
    }
  })
})

it('starts the distro for a click that meets a running background check', async () => {
  const slice = createSlice()
  const background = slice.ensureDetectedAgents()
  const click = slice.ensureDetectedAgents(undefined, { wakeWslDistro: true })
  const secondClick = slice.ensureDetectedAgents(undefined, { wakeWslDistro: true })

  expect(sent.map((check) => check.wake)).toEqual([false, true])
  sent[1].settle()
  sent[0].settle()

  expect(await click).toEqual(['claude'])
  expect(await secondClick).toEqual(['claude'])
  expect(await background).toEqual([])
  expect(slice.readLocalAgentInventory()).toEqual({ ids: ['claude'], state: 'successful' })
})

it('starts the distro for a click after a refused check, and never for a background check', async () => {
  const slice = createSlice()
  const background = slice.ensureDetectedAgents()
  sent[0].settle()
  expect(await background).toEqual([])

  const click = slice.ensureDetectedAgents(undefined, { wakeWslDistro: true })
  sent[1].settle()
  expect(await click).toEqual(['claude'])

  // The stored list answers the next click; only a new check could start the distro.
  expect(await slice.ensureDetectedAgents(undefined, { wakeWslDistro: true })).toEqual(['claude'])
  slice.clearLocalDetectedAgents()
  void slice.ensureDetectedAgents()
  expect(sent.map((check) => check.wake)).toEqual([false, true, false])
})
