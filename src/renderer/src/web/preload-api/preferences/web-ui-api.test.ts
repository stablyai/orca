// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import * as z from 'zod'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'
import { webRuntimeState } from '../../runtime/client/web-runtime-session'
import { getDefaultPersistedState } from '../../../../../shared/orca-profiles/constants'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import {
  UiUpdate,
  UiUpdateFields
} from '../../../../../shared/rpc-contract/client-ui/client-ui-params'
import { StatusBarItem } from '../../../../../shared/rpc-contract/client-ui/client-ui-status-bar-params'
import {
  omitUndefinedValues,
  tolerateUnknownValues
} from '../../../../../shared/rpc-contract/client-ui/ui-update-value-tolerance-params'
import { normalizeLoadedUiState } from '../../../../../main/persistence/loading-store/profile-loading/normalize-loaded-ui-state'
import { hydrateStatusBarItems } from '../../../store/slices/ui/ui-slice-hydration-status-bar-items'

const { callRuntimeResult } = vi.hoisted(() => ({ callRuntimeResult: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeCalls>()),
  callRuntimeResult
}))

import { createWebUiApi } from './web-ui-api'

afterEach(() => {
  callRuntimeResult.mockReset()
  vi.unstubAllGlobals()
  webRuntimeState.activeEnvironment = null
  window.localStorage.clear()
})

it("keeps a paired browser's UI zoom in the browser", async () => {
  // An older host still echoes its own zoom on ui.get.
  callRuntimeResult.mockResolvedValue({ ui: { uiZoomLevel: 0 } })
  const ui = createWebUiApi()

  await ui.set({ uiZoomLevel: 2, editorFontZoomLevel: 1 })
  expect(callRuntimeResult).toHaveBeenCalledWith('ui.set', { editorFontZoomLevel: 1 }, 15_000)

  await ui.get()
  expect(ui.getZoomLevel()).toBe(2)
})

it('saves status bar edits on an older host and preserves visibility choices after upgrade', async () => {
  const legacyUiUpdate = z
    .strictObject(
      tolerateUnknownValues({
        ...UiUpdateFields.omit({ _devinStatusBarDefaultAdded: true }).shape,
        statusBarItems: z
          .array(z.union([StatusBarItem.exclude(['devin']), z.literal('gemini')]))
          .transform((items) => items.filter((item) => item !== 'gemini'))
          .optional()
      })
    )
    .transform(omitUndefinedValues)
  const defaults = getDefaultPersistedState('/tmp/orca-status-bar-test')
  let hostUi: PersistedUIState = {
    ...defaults.ui,
    statusBarItems: ['ssh', 'claude'],
    _portsStatusBarDefaultAdded: true,
    _kimiStatusBarDefaultAdded: true,
    _minimaxStatusBarDefaultAdded: true,
    _antigravityStatusBarDefaultRestored: true,
    _grokStatusBarDefaultAdded: true,
    _cursorStatusBarDefaultAdded: true,
    _zcodeStatusBarDefaultAdded: true,
    _museStatusBarDefaultAdded: true
  }
  let upgraded = false
  webRuntimeState.activeEnvironment = {
    id: 'web-test',
    name: 'Test host',
    createdAt: 0,
    updatedAt: 0,
    lastUsedAt: null,
    runtimeId: 'runtime-test',
    preferredEndpointId: 'test',
    endpoints: []
  }
  callRuntimeResult.mockImplementation(async (method, params) => {
    if (method === 'ui.set') {
      Object.assign(hostUi, upgraded ? UiUpdate.parse(params) : legacyUiUpdate.parse(params))
    }
    return {
      ui: { ...hostUi },
      ...(upgraded && method === 'ui.get' ? { supportsDevinStatusBar: true } : {})
    }
  })
  const ui = createWebUiApi()
  vi.stubGlobal('api', { ui })

  const hydrated = hydrateStatusBarItems(await ui.get())
  expect(hostUi.statusBarItems).toEqual(['ssh', 'claude', 'git-blame'])
  expect(hostUi._gitBlameStatusBarDefaultAdded).toBe(true)
  expect(hostUi).not.toHaveProperty('_devinStatusBarDefaultAdded')

  const withoutClaude = hydrated.filter((item) => item !== 'claude')
  await ui.set({ statusBarItems: withoutClaude })
  expect(hostUi.statusBarItems).toEqual(['ssh', 'git-blame'])
  await ui.setWithAck?.({
    statusBarItems: ['git-blame', 'devin'],
    statusBarVisible: false,
    usagePercentageDisplay: 'remaining'
  })
  expect(hostUi).toMatchObject({
    statusBarItems: ['git-blame'],
    statusBarVisible: false,
    usagePercentageDisplay: 'remaining'
  })

  hostUi = normalizeLoadedUiState(
    { ...defaults, ui: hostUi },
    defaults,
    defaults.onboarding,
    false,
    false,
    () => {}
  )
  upgraded = true
  expect(hostUi._devinStatusBarDefaultAdded).toBe(true)
  expect(hydrateStatusBarItems(await ui.get())).toEqual(['git-blame', 'devin'])
  await ui.set({ statusBarItems: ['git-blame'] })
  const reloaded = createWebUiApi()
  vi.stubGlobal('api', { ui: reloaded })
  expect(hydrateStatusBarItems(await reloaded.get())).toEqual(['git-blame'])
  expect(hostUi._devinStatusBarDefaultAdded).toBe(true)
  await reloaded.set({ statusBarItems: ['git-blame', 'devin'] })
  expect(hostUi.statusBarItems).toEqual(['git-blame', 'devin'])

  // A downgraded host can still read a profile with Devin's item and marker.
  upgraded = false
  await reloaded.get()
  await reloaded.setWithAck?.({
    statusBarItems: ['git-blame', 'devin', 'ssh'],
    _devinStatusBarDefaultAdded: true
  })
  expect(hostUi.statusBarItems).toEqual(['git-blame', 'ssh'])
})
