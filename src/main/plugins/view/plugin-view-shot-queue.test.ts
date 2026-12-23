import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import type { PluginViewRequestBody } from '../../../shared/plugins/view/plugin-view-protocol'
import { createPluginViewDesktop, type PluginViewDesktopDeps } from './plugin-view-desktop'

const sent = vi.hoisted((): string[] => [])

vi.mock('./plugin-view-renderer-relay', () => ({
  requestPluginViewFromRenderer: async (_contents: WebContents, body: PluginViewRequestBody) => {
    const width = body.kind === 'replay-panel' ? body.replay.width : ''
    sent.push(`${body.kind} ${width}`.trim())
    return body.kind === 'replay-panel'
      ? { requestId: 'r', ok: false, code: 'not_drawn', message: `${width} failed` }
      : { requestId: 'r', ok: true }
  }
}))

it('starts a second shot on the same window only after the first one ended, even a failed one', async () => {
  const contents = { isDestroyed: () => false, getBackgroundThrottling: () => false }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a replay shot reads only the window's renderer and whether it is shown.
  const view = createPluginViewDesktop({
    rendererContents: () => contents,
    windowShown: () => false
  } as unknown as PluginViewDesktopDeps)
  const shoot = (width: number) =>
    view.shotReplay({ pluginKey: 'p', panelId: 'main', scenario: 's', tree: null, width })
  const first = shoot(300)
  const second = shoot(400)
  await expect(first).rejects.toThrow('300 failed')
  await expect(second).rejects.toThrow('400 failed')
  expect(sent).toEqual(['replay-panel 300', 'end-capture', 'replay-panel 400', 'end-capture'])
})
