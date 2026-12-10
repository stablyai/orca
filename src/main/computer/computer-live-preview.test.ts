import { describe, expect, it } from 'vitest'
import type {
  ComputerWindowCapture,
  ComputerSnapshotResult
} from '../../shared/computer/computer-use-runtime-types'
import { ComputerLivePreview } from './computer-live-preview'
import { RuntimeClientError } from './runtime-client-error'

const CLI = { caller: { kind: 'local-cli' } }

function observed(pid: number, windowId: number): ComputerSnapshotResult {
  return {
    snapshot: {
      id: 'snapshot',
      app: { name: `App ${pid}`, bundleId: null, pid },
      window: { id: windowId, title: 'Doc', width: 400, height: 300 },
      coordinateSpace: 'window',
      treeText: '',
      elementCount: 0,
      focusedElementId: null
    },
    screenshot: null,
    screenshotStatus: { state: 'skipped', reason: 'no_screenshot_flag' }
  }
}

function display(pid: number, windowId: number): ComputerWindowCapture {
  return {
    title: 'Doc',
    isOffscreen: false,
    screenshot: { data: `${pid}-${windowId}`, format: 'jpeg', width: 16, height: 10 }
  }
}

describe('ComputerLivePreview', () => {
  it('projects a delivered point into the actual crop or display, never into missing or resized geometry', async () => {
    let now = 5_000
    let windowWidth = 400
    const preview = new ComputerLivePreview(
      async ({ pid, windowId, scope }) => ({
        ...display(pid, windowId),
        captureArea: {
          windowWidth,
          windowHeight: 300,
          ...(scope === 'display'
            ? { x: 50, y: -164, width: 1200, height: 656 }
            : { x: 0, y: 28, width: 400, height: 272 })
        }
      }),
      () => now
    )
    const noteClick = (x: number, y: number, windowId = 101): void =>
      preview.note(
        'a',
        CLI,
        {
          ...observed(11, 101),
          action: {
            path: 'synthetic',
            clickPoint: { x, y, windowWidth: 400, windowHeight: 300, windowId, at: 5_000 }
          }
        },
        true
      )
    const click = async (scope: 'window' | 'display' = 'window') => {
      const state = await preview.read('a', true, scope)
      return state.state === 'live' ? state.frame?.click : undefined
    }
    noteClick(200, 164)
    expect(await click()).toEqual({ x: 0.5, y: 0.5, at: 5_000 })
    expect(await click('display')).toEqual({ x: 0.125, y: 0.5, at: 5_000 })
    windowWidth = 450
    expect(await click()).toBeUndefined()
    windowWidth = 400
    noteClick(20, 12)
    expect(await click()).toBeUndefined()
    expect(await click('display')).toBeUndefined()
    noteClick(200, 164, 99)
    expect(await click()).toBeUndefined()
    noteClick(200, 164)
    preview.note('a', CLI, observed(11, 102))
    preview.note('a', CLI, observed(11, 101))
    expect(await click()).toBeUndefined()
    noteClick(200, 164)
    now += 1_500
    expect(await click()).toBeUndefined()
  })

  it('lets only this host’s CLI name a chat, and shows each chat only its own window', async () => {
    const asked: string[] = []
    const preview = new ComputerLivePreview(async ({ pid, windowId, scope }) => {
      asked.push(`${pid}-${windowId}-${scope}`)
      return display(pid, windowId)
    })
    preview.note('chat-a', CLI, observed(11, 101))
    preview.note('chat-b', CLI, observed(22, 202))
    preview.note(
      'chat-c',
      { caller: { kind: 'paired-device' }, pairedDeviceId: 'phone' },
      observed(33, 303)
    )
    preview.note('chat-d', { caller: { kind: 'desktop' } }, observed(44, 404))

    expect(await preview.read('chat-a', true)).toMatchObject({
      state: 'live',
      frame: { src: 'data:image/jpeg;base64,11-101' }
    })
    expect(await preview.read('chat-b', true, 'display')).toMatchObject({
      frame: { src: 'data:image/jpeg;base64,22-202' }
    })
    expect(await preview.read('chat-c', true)).toEqual({ state: 'idle' })
    expect(await preview.read('chat-d', true)).toEqual({ state: 'idle' })
    expect(asked).toEqual(['11-101-window', '22-202-display'])
  })

  it('never returns the old window’s pixels or failure once the chat moved on', async () => {
    let fail = false
    const preview = new ComputerLivePreview(async ({ pid, windowId }) => {
      // The agent switches windows while this capture is in flight.
      preview.note('chat-a', CLI, observed(11, windowId + 1))
      if (fail) {
        throw new RuntimeClientError('window_not_found', 'closed')
      }
      return display(pid, windowId)
    })
    preview.note('chat-a', CLI, observed(11, 101))
    expect(await preview.read('chat-a', true)).toEqual({
      state: 'live',
      target: expect.objectContaining({ appName: 'App 11' })
    })
    fail = true
    expect(await preview.read('chat-a', true)).toEqual({
      state: 'live',
      target: expect.objectContaining({ appName: 'App 11' })
    })
  })

  it('says why there are no pixels', async () => {
    let failure: Error | null = null
    const preview = new ComputerLivePreview(async ({ pid, windowId }) => {
      if (failure) {
        throw failure
      }
      return { ...display(pid, windowId), isOffscreen: true, screenshot: undefined }
    })
    preview.note('chat-a', CLI, observed(11, 101))
    const reasons: string[] = []
    for (const next of [
      new RuntimeClientError('permission_denied', 'no screen recording'),
      new RuntimeClientError('app_not_found', 'quit'),
      new RuntimeClientError('unsupported_capability', 'linux'),
      null
    ]) {
      failure = next
      const answer = await preview.read('chat-a', true)
      reasons.push(answer.state === 'unavailable' ? answer.reason : answer.state)
    }
    expect(reasons).toEqual(['permission_denied', 'window_closed', 'unsupported', 'window_hidden'])
  })
})
