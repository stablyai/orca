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

// A copy, a scratch folder Windows still holds, and a drive under /offline that never answers.
vi.mock('node:fs/promises', () => ({
  mkdtemp: async (prefix: string) => `${prefix}1`,
  copyFile: async () => {},
  realpath: (path: string) =>
    path.startsWith('/offline/') ? new Promise(() => {}) : Promise.resolve(path),
  rm: async () => {
    throw new Error('EBUSY: resource busy or locked, rmdir')
  }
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

const plugin = {
  rootDir: '/plugins/p',
  manifest: {
    name: 'P',
    contributes: {
      panels: [{ id: 'main', title: 'Main', ui: 'components' }],
      customEditors: [{ id: 'board', title: 'Board', filenames: [], extensions: ['.board'] }]
    }
  }
}

const listed = [{ pluginKey: 'p', status: 'running' }]

function panelShots(
  capturePage: () => Promise<NativeImage>,
  windowShown: () => boolean,
  list = async (): Promise<unknown[]> => listed
) {
  const contents = {
    isDestroyed: () => false,
    getBackgroundThrottling: () => false,
    getZoomFactor: () => 1,
    capturePage
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a components panel or editor shot reads only the window's renderer, whether it is shown, the plugin list, its guests and its logs.
  return createPluginViewDesktop({
    rendererContents: () => contents,
    windowShown,
    source: { list, findValidPlugin: () => plugin },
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

it('sends nothing for a shot its caller gave up on while it waited, and runs the next one', async () => {
  const view = panelShots(
    async () => drawn,
    () => false
  )
  const gaveUp = new AbortController()
  const first = view.shot({ pluginKey: 'p' })
  const abandoned = view.shot({ pluginKey: 'p' }, gaveUp.signal)
  const third = view.shot({ pluginKey: 'p' })
  gaveUp.abort()
  await first
  await expect(abandoned).rejects.toMatchObject({ name: 'AbortError' })
  await expect(third).resolves.toMatchObject({ png: Buffer.from('png').toString('base64') })
  expect(sent).toEqual([
    'open-panel current theme',
    'end-capture',
    'open-panel current theme',
    'end-capture'
  ])
})

it('starts the next shot while an editor shot waits on a drive that never answers', async () => {
  const view = panelShots(
    async () => drawn,
    () => false
  )
  void view.shotEditor({ pluginKey: 'p', filePath: '/offline/plan.board' })
  await expect(view.shot({ pluginKey: 'p' })).resolves.toMatchObject({
    png: Buffer.from('png').toString('base64')
  })
  expect(sent).toEqual(['open-panel current theme', 'end-capture'])
})

it('fails an editor shot with its own error when its scratch folder cannot be removed', async () => {
  const view = panelShots(
    async () => drawn,
    () => false
  )
  await expect(
    view.shotEditor({ pluginKey: 'p', filePath: '/work/plan.board', acts: [{ key: 'r' }] })
  ).rejects.toThrow('Orca did not report where the editor is drawn.')
})

it('lets open wait as long as the plugin list takes, past the shot step limit', async () => {
  vi.useFakeTimers()
  const view = panelShots(
    async () => drawn,
    () => false,
    () => new Promise((resolve) => setTimeout(() => resolve(listed), 15_000))
  )
  const opened = view.open({ pluginKey: 'p' })
  await vi.advanceTimersByTimeAsync(15_000)
  await expect(opened).resolves.toEqual({
    pluginKey: 'p',
    kind: 'panel',
    panelId: 'main',
    title: 'Main'
  })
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
