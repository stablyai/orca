// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BrowserCookieImportSitePicker } from './BrowserCookieImportSitePicker'
import type { BrowserCookieImportSiteScopeState } from './browser-cookie-import-site-scope'

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))

const siteScope: BrowserCookieImportSiteScopeState = {
  pageSite: null,
  scope: { mode: 'chosen', sites: [] },
  setScope: () => {},
  markListLoading: () => {},
  keepChosenIn: () => {},
  sites: () => []
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  mocks.rpc.mockReset()
})

function renderPicker(environmentId: string | null): void {
  render(
    <BrowserCookieImportSitePicker
      source={{ browserFamily: 'chrome', profileDirectory: 'Default', browserLabel: 'Chrome' }}
      environmentId={environmentId}
      siteScope={siteScope}
      disabled={false}
    />
  )
}

it("shows a site-list failure without Electron's IPC wrapper", async () => {
  vi.stubGlobal('api', {
    browser: {
      sessionListSourceSites: () =>
        Promise.reject(
          new Error(
            "Error invoking remote method 'browser:session:listSourceSites': Error: Chrome profile is locked"
          )
        )
    }
  })

  renderPicker(null)

  expect((await screen.findByRole('alert')).textContent).toBe('Chrome profile is locked')
})

it("shows a paired server's site-list failure without Electron's IPC wrapper", async () => {
  vi.stubGlobal('api', {
    browser: { sessionDetectBrowsersForClientHost: () => Promise.resolve(null) }
  })
  mocks.rpc.mockRejectedValue(
    new Error(
      "Error invoking remote method 'runtimeEnvironments:call': Error: Chrome profile is locked"
    )
  )

  renderPicker('env-1')

  expect((await screen.findByRole('alert')).textContent).toBe('Chrome profile is locked')
})
