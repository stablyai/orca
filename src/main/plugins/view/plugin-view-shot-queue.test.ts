import type { NativeImage, WebContents } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import type { PluginViewRequestBody } from '../../../shared/plugins/view/plugin-view-protocol'
import { createPluginViewDesktop, type PluginViewDesktopDeps } from './plugin-view-desktop'

const sent = vi.hoisted((): string[] => [])

vi.mock('./plugin-view-renderer-relay', () => ({
  requestPluginViewFromRenderer: async (_contents: WebContents, body: PluginViewRequestBody) => {
    if (body.kind === 'replay-panel') {
      sent.push(`replay-panel ${body.replay.width}`)
      return {
        requestId: 'r',
        ok: false,
        code: 'replay_not_drawn',
        message: `${body.replay.width} failed`
      }
    }
    if (body.kind === 'open-panel') {
      const colorScheme = body.capture?.colorScheme
      sent.push(`open-panel ${colorScheme ?? 'current theme'}`)
      return {
        requestId: 'r',
        ok: true,
        panel: {
          rect: { x: 0, y: 0, width: 3, height: 1 },
          ui: 'components',
          guestUrl: null,
          issue: null,
          colorScheme: colorScheme ?? 'light',
          themeApplied: colorScheme !== undefined,
          settled: true
        }
      }
    }
    sent.push(body.kind)
    return { requestId: 'r', ok: true }
  }
}))

vi.mock('./plugin-view-target', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./plugin-view-target')>()),
  resolvePluginViewPanel: async (_source: unknown, pluginKey: string) => ({
    pluginKey,
    panelId: 'main',
    title: 'Main',
    ui: 'components',
    guestRevision: 'rev'
  })
}))

afterEach(() => {
  sent.length = 0
  vi.useRealTimers()
})

// Three colors, so the capture is not taken for a bare background and retried.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capture reads only these four members of the image.
const drawn = {
  isEmpty: () => false,
  getSize: () => ({ width: 3, height: 1 }),
  toBitmap: () => Buffer.from([1, 0, 0, 255, 2, 0, 0, 255, 3, 0, 0, 255]),
  toPNG: () => Buffer.from('png')
} as unknown as NativeImage

function panelShots(capturePage: () => Promise<NativeImage>, windowShown: () => boolean) {
  const contents = {
    isDestroyed: () => false,
    getBackgroundThrottling: () => false,
    getZoomFactor: () => 1,
    capturePage
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a components panel shot reads only the window's renderer, whether it is shown, its guests and its logs.
  return createPluginViewDesktop({
    rendererContents: () => contents,
    windowShown,
    guestsOf: () => [],
    logsSince: () => ({ lines: [], cursor: 'c' })
  } as unknown as PluginViewDesktopDeps)
}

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

it('ends a shot whose capture never returns and still captures the next shot', async () => {
  vi.useFakeTimers()
  const capturePage = vi
    .fn<() => Promise<NativeImage>>()
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValue(drawn)
  const view = panelShots(capturePage, () => false)
  const first = view.shot({ pluginKey: 'p' })
  const second = view.shot({ pluginKey: 'p' })
  const firstStopped = expect(first).rejects.toMatchObject({
    data: { reason: 'shot_step_timeout' }
  })
  await vi.advanceTimersByTimeAsync(10_000)
  await firstStopped
  await expect(second).resolves.toMatchObject({ png: Buffer.from('png').toString('base64') })
  expect(sent).toEqual([
    'open-panel current theme',
    'end-capture',
    'open-panel current theme',
    'end-capture'
  ])
})

it('decides the theme when its turn comes, so a window shown while it waited is not themed', async () => {
  let finishFirstCapture = (): void => {}
  const capturePage = vi
    .fn<() => Promise<NativeImage>>()
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finishFirstCapture = () => resolve(drawn)
      })
    )
    .mockResolvedValue(drawn)
  let shown = false
  const view = panelShots(capturePage, () => shown)
  const first = view.shot({ pluginKey: 'p' })
  const second = view.shot({ pluginKey: 'p', colorScheme: 'dark' })
  await vi.waitFor(() => expect(capturePage).toHaveBeenCalledTimes(1))
  shown = true
  finishFirstCapture()
  await first
  await expect(second).resolves.toMatchObject({
    themeReason: expect.stringContaining('the Orca window is visible')
  })
  expect(sent).toEqual([
    'open-panel current theme',
    'end-capture',
    'open-panel current theme',
    'end-capture'
  ])
})
