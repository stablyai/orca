import { describe, expect, it } from 'vitest'
import { RemoteBrowserCssViewportSync } from './remote-browser-css-viewport-sync'
import { resolveRemoteBrowserCssViewport } from './remote-browser-page-input-model'
import {
  RemoteBrowserOperationTokens,
  type RemoteBrowserViewportSize
} from './remote-browser-stream-tokens'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function evalResult(width: number, height: number): { result: string } {
  return { result: JSON.stringify({ width, height }) }
}

describe('RemoteBrowserCssViewportSync generation ordering (STA-21144)', () => {
  it('prevents a slower pre-resize browser.eval from overwriting newer CSS geometry or clearing it on late failure', async () => {
    const tokens = new RemoteBrowserOperationTokens({
      isMounted: () => true,
      isActive: () => true,
      getTabId: () => 'tab-1',
      getEnvironmentId: () => 'env-1',
      browserPageExists: () => true
    })
    tokens.setRemotePage('page-1')

    let requestedSize: RemoteBrowserViewportSize = { width: 800, height: 600 }
    let cssViewportSize: RemoteBrowserViewportSize | null = null
    const pendingEvals: Deferred<unknown>[] = []

    const sync = new RemoteBrowserCssViewportSync({
      readTarget: () => ({ kind: 'environment', environmentId: 'env-1' }),
      readWorktree: () => 'worktree:wt-1',
      readViewportSize: () => requestedSize,
      createOperationToken: (pageId) => tokens.createOperationToken(pageId),
      isCurrentOperationToken: (token) => tokens.isCurrent(token),
      evalCssViewport: () => {
        const deferred = createDeferred<unknown>()
        pendingEvals.push(deferred)
        return deferred.promise
      },
      setCssViewportSize: (size) => {
        cssViewportSize = size
      }
    })

    // Sync #1 starts before resize completes.
    const firstSync = sync.sync('page-1')
    // Resize invalidates cached CSS size, then Sync #2 runs after the resized frame arrives.
    requestedSize = { width: 1440, height: 900 }
    sync.invalidate()
    const secondSync = sync.sync('page-1')

    // Newer Sync #2 resolves first with post-resize dimensions.
    pendingEvals[1]!.resolve(evalResult(1440, 900))
    await secondSync
    expect(cssViewportSize).toEqual({ width: 1440, height: 900 })

    // Slower pre-resize Sync #1 resolves later with stale 800x600 — must NOT overwrite 1440x900.
    pendingEvals[0]!.resolve(evalResult(800, 600))
    await firstSync
    expect(cssViewportSize).toEqual({ width: 1440, height: 900 })
    expect(
      resolveRemoteBrowserCssViewport({
        cssViewportSize,
        requestedViewportSize: requestedSize,
        frameMetadata: { deviceWidth: 1440, deviceHeight: 900, zoomFactor: 1 },
        naturalSize: { width: 1440, height: 900 }
      })
    ).toEqual({ width: 1440, height: 900 })

    // A failing older Sync #3 settling after Sync #4 succeeds must NOT clear valid CSS geometry.
    const thirdSync = sync.sync('page-1')
    const fourthSync = sync.sync('page-1')
    pendingEvals[3]!.resolve(evalResult(1200, 800))
    await fourthSync
    pendingEvals[2]!.reject(new Error('timeout'))
    await thirdSync
    expect(cssViewportSize).toEqual({ width: 1200, height: 800 })

    // Invalidation or token supersession drops any in-flight eval before it can re-populate stale data.
    const fifthSync = sync.sync('page-1')
    tokens.supersedeOperations()
    pendingEvals[4]!.resolve(evalResult(640, 480))
    await fifthSync
    expect(cssViewportSize).toEqual({ width: 1200, height: 800 })
  })
})
