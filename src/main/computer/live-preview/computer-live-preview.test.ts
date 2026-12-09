import { describe, expect, it } from 'vitest'
import type { ComputerWindowCaptureResult } from '../../../shared/computer/computer-use-runtime-types'
import { RuntimeClientError } from '../runtime-client-error'
import { ComputerLivePreviewReader } from './computer-live-preview'
import { ComputerLivePreviewTargets } from './computer-live-preview-targets'

function observed(pid: number, windowId: number, title = `window ${windowId}`) {
  return {
    snapshot: { app: { name: `App ${pid}`, bundleId: null, pid }, window: { id: windowId, title } }
  }
}

function captured(pid: number, windowId: number): ComputerWindowCaptureResult {
  return {
    app: { name: `App ${pid}`, bundleId: null, pid },
    window: {
      id: windowId,
      title: `window ${windowId}`,
      width: 400,
      height: 300,
      isOffscreen: false
    },
    screenshot: {
      data: `pixels-of-${pid}-${windowId}`,
      format: 'jpeg',
      width: 400,
      height: 300,
      scale: 1
    }
  }
}

describe('ComputerLivePreviewReader', () => {
  it('captures only the asking chat’s own window', async () => {
    const targets = new ComputerLivePreviewTargets()
    const asked: { pid: number; windowId: number }[] = []
    const reader = new ComputerLivePreviewReader(
      targets,
      async ({ pid, windowId }) => {
        asked.push({ pid, windowId })
        return captured(pid, windowId)
      },
      'darwin'
    )
    targets.note('chat-a', observed(11, 101))
    targets.note('chat-b', observed(22, 202))

    const a = await reader.read('chat-a', { frame: true, maxEdge: 960 })
    const b = await reader.read('chat-b', { frame: true, maxEdge: 960 })

    expect(a).toMatchObject({ state: 'live', frame: { data: 'pixels-of-11-101' } })
    expect(b).toMatchObject({ state: 'live', frame: { data: 'pixels-of-22-202' } })
    expect(asked).toEqual([
      { pid: 11, windowId: 101 },
      { pid: 22, windowId: 202 }
    ])
    expect(await reader.read('chat-c', { frame: true, maxEdge: 960 })).toEqual({ state: 'idle' })
  })

  it('never returns the old window’s pixels or failure once the chat moved on', async () => {
    const targets = new ComputerLivePreviewTargets()
    let failCapture = false
    const reader = new ComputerLivePreviewReader(
      targets,
      async ({ pid, windowId }) => {
        // The agent switches windows while this capture is in flight.
        targets.note('chat-a', observed(11, 102))
        if (failCapture) {
          throw new RuntimeClientError('window_not_found', 'closed')
        }
        return captured(pid, windowId)
      },
      'darwin'
    )
    targets.note('chat-a', observed(11, 101))
    const first = targets.get('chat-a')!.revision

    const switched = await reader.read('chat-a', { frame: true, maxEdge: 960 })
    expect(switched).toEqual({
      state: 'live',
      target: expect.objectContaining({ windowId: 102, revision: first + 1 })
    })

    targets.note('chat-a', observed(11, 101))
    failCapture = true
    const failedOld = await reader.read('chat-a', { frame: true, maxEdge: 960 })
    expect(failedOld).toEqual({ state: 'live', target: expect.objectContaining({ windowId: 102 }) })
  })

  it('reports why there are no pixels instead of a frame', async () => {
    const targets = new ComputerLivePreviewTargets()
    let failure: Error | null = null
    let offscreen = false
    const reader = new ComputerLivePreviewReader(
      targets,
      async ({ pid, windowId }) => {
        if (failure) {
          throw failure
        }
        const result = captured(pid, windowId)
        return offscreen
          ? { ...result, window: { ...result.window, isOffscreen: true }, screenshot: null }
          : result
      },
      'darwin'
    )
    targets.note('chat-a', observed(11, 101))
    const read = () => reader.read('chat-a', { frame: true, maxEdge: 960 })

    failure = new RuntimeClientError('permission_denied', 'no screen recording')
    expect(await read()).toMatchObject({ state: 'unavailable', reason: 'permission_denied' })
    failure = new RuntimeClientError('window_not_found', 'closed')
    expect(await read()).toMatchObject({ state: 'unavailable', reason: 'window_closed' })
    failure = null
    offscreen = true
    expect(await read()).toMatchObject({ state: 'unavailable', reason: 'window_hidden' })

    const linux = new ComputerLivePreviewReader(
      targets,
      () => Promise.reject(new Error('unused')),
      'linux'
    )
    expect(await linux.read('chat-a', { frame: true, maxEdge: 960 })).toMatchObject({
      state: 'unavailable',
      reason: 'unsupported'
    })
  })
})

describe('ComputerLivePreviewTargets', () => {
  it('changes revision only when the chat moves to another window', () => {
    const targets = new ComputerLivePreviewTargets()
    targets.note('chat-a', observed(11, 101))
    const first = targets.get('chat-a')!.revision
    targets.note('chat-a', observed(11, 101, 'renamed'))
    expect(targets.get('chat-a')).toMatchObject({ revision: first, windowTitle: 'renamed' })
    targets.note('chat-a', {
      snapshot: { app: { name: 'No window', pid: 11 }, window: { id: null } }
    })
    expect(targets.get('chat-a')!.windowId).toBe(101)
    targets.note('chat-a', observed(11, 102))
    expect(targets.get('chat-a')!.revision).toBe(first + 1)
    targets.note('chat-a', observed(12, 102))
    expect(targets.get('chat-a')!.revision).toBe(first + 2)
  })
})
