// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  state: { activityBarPosition: 'side', rightSidebarWidth: 350 },
  show: vi.fn()
}))

vi.mock('../../../../../shared/plugins/declarative/plugin-declarative-tree', () => ({
  parsePluginDeclarativeTree: (tree: unknown) => ({ ok: true, tree })
}))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => mocks.state }
}))
vi.mock('@/store/plugins/capture/plugin-shot-replay', () => ({
  usePluginShotReplayStore: { getState: () => ({ show: mocks.show, clear: () => {} }) }
}))
vi.mock('@/store/plugins/capture/plugin-view-capture', () => ({
  usePluginViewCaptureStore: { getState: () => ({ begin: () => {} }) }
}))
vi.mock('../../right-sidebar/layout/right-sidebar-width', () => ({
  clampRightSidebarPanelWidth: (width: number) => width,
  selectRightSidebarActivityBarWidth: (state: { activityBarPosition: string }) =>
    state.activityBarPosition === 'side' ? 40 : 0,
  selectRightSidebarOccupiedWidth: () => 0
}))
vi.mock('./plugin-view-panel-settle', () => ({
  nextPaintedFrames: async () => {},
  waitForColorScheme: async () => {}
}))

import { replayPluginPanel } from './plugin-view-replay'

afterEach(() => {
  document.body.innerHTML = ''
  mocks.show.mockClear()
})

/** The shell with its right panel open, `clientWidth` wide; stacked puts it above the workspace. */
function mountRightPanel(stacked: boolean, clientWidth: number): void {
  const shell = document.createElement('div')
  if (stacked) {
    shell.setAttribute('data-right-sidebar-stacked', '')
  }
  const panel = document.createElement('div')
  panel.setAttribute('data-right-sidebar-open', '')
  Object.defineProperty(panel, 'clientWidth', { value: clientWidth })
  shell.appendChild(panel)
  document.body.appendChild(shell)
}

async function replayedWidth(): Promise<number> {
  // timeoutMs 0: the preview never draws here; only the width handed to it matters.
  const request = { kind: 'replay-panel', requestId: 'r1', replay: { tree: {}, timeoutMs: 0 } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the replay reads only requestId and the replay's tree, width and timeoutMs.
  await replayPluginPanel(request as unknown as Parameters<typeof replayPluginPanel>[0])
  expect(mocks.show).toHaveBeenCalledTimes(1)
  return mocks.show.mock.calls[0][0].width
}

describe('replayPluginPanel width without a scenario width', () => {
  it('draws at the stacked panel width less the side activity bar', async () => {
    mountRightPanel(true, 900)
    expect(await replayedWidth()).toBe(860)
  })

  it('draws at the full stacked width when the activity bar is on top', async () => {
    mocks.state.activityBarPosition = 'top'
    try {
      mountRightPanel(true, 900)
      expect(await replayedWidth()).toBe(900)
    } finally {
      mocks.state.activityBarPosition = 'side'
    }
  })

  it.each([
    ['hidden', 0],
    ['no wider than the side activity bar', 40]
  ])('keeps the saved width when the stacked panel is %s', async (_n, clientWidth) => {
    mountRightPanel(true, clientWidth)
    expect(await replayedWidth()).toBe(350)
  })

  it('keeps the saved width beside the workspace', async () => {
    mountRightPanel(false, 900)
    expect(await replayedWidth()).toBe(350)
  })
})
