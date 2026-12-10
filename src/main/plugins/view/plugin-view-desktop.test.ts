import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { PluginCliError } from '../../../shared/plugins/approval/plugin-cli-approval'
import {
  PLUGIN_VIEW_NOT_SHOWN_CODE,
  type PluginViewReply,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import type { PluginHostListEntry } from '../../../shared/plugins/plugin-list-entry'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { BitmapImageFactory } from './plugin-view-capture'

const mockRequestPluginViewFromRenderer =
  vi.fn<
    (
      contents: WebContents,
      body: PluginViewRequestBody,
      timeoutMs: number
    ) => Promise<PluginViewReply>
  >()

vi.mock('./plugin-view-renderer-relay', () => ({
  requestPluginViewFromRenderer: (
    contents: WebContents,
    body: PluginViewRequestBody,
    timeoutMs: number
  ) => mockRequestPluginViewFromRenderer(contents, body, timeoutMs)
}))

import { createPluginViewDesktop } from './plugin-view-desktop'

function createDesktop() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only lifecycle and throttling checks are read on WebContents.
  const contents = {
    isDestroyed: () => false,
    getBackgroundThrottling: () => false,
    setBackgroundThrottling: () => {}
  } as unknown as WebContents

  const entry: PluginHostListEntry = {
    pluginKey: 'local.sample',
    consentFingerprint: null,
    name: 'Sample Plugin',
    version: '1.0.0',
    publisher: 'local',
    status: 'running',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [],
    commands: [],
    hasWorker: false,
    restarts: 0
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolvePluginViewPanel reads manifest.contributes.panels and contentHash.
  const plugin = {
    rootDir: '/tmp/sample-plugin',
    contentHash: 'a'.repeat(64),
    manifest: {
      name: 'Sample Plugin',
      contributes: {
        panels: [{ id: 'panel-one', title: 'Panel One', ui: 'components' }],
        customEditors: []
      }
    }
  } as unknown as ValidDiscoveredPlugin

  return createPluginViewDesktop({
    rendererContents: () => contents,
    windowShown: () => true,
    source: {
      list: async () => [entry],
      findValidPlugin: (key) => (key === 'local.sample' ? plugin : null)
    },
    logsSince: () => ({ lines: [], cursor: '0' }),
    guestsOf: () => [],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: not_shown returns before capturePluginPanelPng runs.
    imageFromBitmap: (() => ({})) as unknown as BitmapImageFactory
  })
}

describe('createPluginViewDesktop not_shown mapping (V-13)', () => {
  afterEach(() => {
    mockRequestPluginViewFromRenderer.mockReset()
  })

  it('maps renderer not_shown from open() to a PluginCliError with reason not_shown', async () => {
    mockRequestPluginViewFromRenderer.mockResolvedValueOnce({
      requestId: 'req-1',
      ok: false,
      code: PLUGIN_VIEW_NOT_SHOWN_CODE,
      message: 'This page does not show plugin panels.'
    })

    const openPromise = createDesktop().open({
      pluginKey: 'local.sample',
      panelId: 'panel-one'
    })

    await expect(openPromise).rejects.toBeInstanceOf(PluginCliError)
    await expect(openPromise).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'This page does not show plugin panels.',
      data: {
        reason: PLUGIN_VIEW_NOT_SHOWN_CODE,
        nextSteps: []
      }
    })
  })

  it('maps renderer not_shown from shot() without ifShown to a PluginCliError, and with ifShown to PluginShotNotShown', async () => {
    mockRequestPluginViewFromRenderer.mockImplementation(async (_contents, body) => {
      if (body.kind === 'end-capture') {
        return { requestId: 'end-1', ok: true }
      }
      return {
        requestId: 'shot-1',
        ok: false,
        code: PLUGIN_VIEW_NOT_SHOWN_CODE,
        message: 'This page does not show plugin panels.'
      }
    })

    const shotPromise = createDesktop().shot({
      pluginKey: 'local.sample',
      panelId: 'panel-one'
    })
    await expect(shotPromise).rejects.toBeInstanceOf(PluginCliError)
    await expect(shotPromise).rejects.toMatchObject({
      code: 'invalid_argument',
      data: { reason: PLUGIN_VIEW_NOT_SHOWN_CODE }
    })

    const ifShownResult = await createDesktop().shot({
      pluginKey: 'local.sample',
      panelId: 'panel-one',
      ifShown: true
    })
    expect(ifShownResult).toEqual({
      pluginKey: 'local.sample',
      panelId: 'panel-one',
      title: 'Panel One',
      notShown: 'This page does not show plugin panels.'
    })
  })
})
