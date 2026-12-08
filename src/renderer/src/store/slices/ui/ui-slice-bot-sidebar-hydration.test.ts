import { describe, expect, it, vi } from 'vitest'
import { botShowAllWorkersKey } from '../../../../../shared/bots/bot-chat-tree'
import { omitPairingLocalUiFields } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import { UiUpdate } from '../../../../../shared/rpc-contract/client-ui/client-ui-params'
import { hydrateBotSidebarState } from './ui-slice-bot-sidebar-hydration'
import { createUIStore, makePersistedUI } from './ui-slice-test-harness'

describe('botShowAllWorkers persistence and hydration', () => {
  it('validates UiUpdate strictly and strips pairing-local botShowAllWorkers', () => {
    const key = botShowAllWorkersKey('local', 'bot-1')
    const parsed = UiUpdate.safeParse({ botShowAllWorkers: { [key]: true } })
    expect(parsed.success).toBe(true)
    expect(parsed.success && parsed.data).toEqual({ botShowAllWorkers: { [key]: true } })

    const forwarded = omitPairingLocalUiFields({
      botShowAllWorkers: { [key]: true },
      sidebarWidth: 280
    })
    expect(forwarded).toEqual({ sidebarWidth: 280 })
    expect('botShowAllWorkers' in forwarded).toBe(false)
  })

  it('normalizes persisted botShowAllWorkers on hydration and round-trips store writes', () => {
    const setUi = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', { api: { ui: { set: setUi } } })
    try {
      const localKey = botShowAllWorkersKey('local', 'bot-1')
      const remoteKey = botShowAllWorkersKey('runtime:box-1', 'bot-1')

      const hydrated = hydrateBotSidebarState(
        makePersistedUI({
          botShowAllWorkers: {
            [localKey]: true,
            [remoteKey]: false
          }
        }),
        {}
      )
      expect(hydrated.botShowAllWorkers).toEqual({ [localKey]: true })

      const store = createUIStore()
      store.getState().setBotShowAllWorkers('local', 'bot-1', true)
      expect(store.getState().botShowAllWorkers).toEqual({ [localKey]: true })
      expect(setUi).toHaveBeenLastCalledWith({ botShowAllWorkers: { [localKey]: true } })

      const restarted = createUIStore()
      restarted
        .getState()
        .hydratePersistedUI(makePersistedUI({ botShowAllWorkers: { [localKey]: true } }))
      expect(restarted.getState().botShowAllWorkers).toEqual({ [localKey]: true })

      restarted.getState().setBotShowAllWorkers('local', 'bot-1', false)
      expect(restarted.getState().botShowAllWorkers).toEqual({})
      expect(setUi).toHaveBeenLastCalledWith({ botShowAllWorkers: {} })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
