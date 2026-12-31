import { defineMethod, defineStreamingMethod } from '../../core'
import { runWithActiveRpcCaller } from '../../callers/active-call'
import { BrowserTarget } from '#shared/rpc-contract/rpc-param-primitives'
import {
  GrabAwait,
  GrabCancel,
  GrabNavigate,
  GrabPickedPresent,
  GrabCaptureSelection,
  GrabSetMode,
  GrabViewportBridge
} from '#shared/rpc-contract/browser/browser-grab-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

/** Element selection for viewers of a streamed page; see BROWSER_GRAB_RUNTIME_CAPABILITY. */
export const BROWSER_GRAB_METHODS = [
  defineMethod({
    name: 'browser.grab.setMode',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: GrabSetMode,
    handler: async (
      params,
      { runtime, signal }
    ): Promise<RpcResultByMethod['browser.grab.setMode']> =>
      runtime.browserGrabSetMode(params, signal)
  }),
  defineMethod({
    name: 'browser.grab.await',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: GrabAwait,
    handler: async (
      params,
      { runtime, signal }
    ): Promise<RpcResultByMethod['browser.grab.await']> => runtime.browserGrabAwait(params, signal)
  }),
  defineMethod({
    name: 'browser.grab.cancel',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: GrabCancel,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['browser.grab.cancel']> =>
      runtime.browserGrabCancel(params)
  }),
  defineMethod({
    name: 'browser.grab.pickedPresent',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: GrabPickedPresent,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['browser.grab.pickedPresent']> =>
      runtime.browserGrabPickedPresent(params)
  }),
  defineMethod({
    name: 'browser.grab.captureSelection',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: GrabCaptureSelection,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['browser.grab.captureSelection']> =>
      runtime.browserGrabCaptureSelection(params)
  }),
  defineMethod({
    name: 'browser.grab.extractHover',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: BrowserTarget,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['browser.grab.extractHover']> =>
      runtime.browserGrabExtractHover(params)
  }),
  defineMethod({
    name: 'browser.grab.navigate',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: GrabNavigate,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['browser.grab.navigate']> =>
      runtime.browserGrabNavigate(params)
  }),
  defineMethod({
    name: 'browser.grab.viewportBridge',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: GrabViewportBridge,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['browser.grab.viewportBridge']> =>
      runtime.browserGrabViewportBridge(params)
  }),
  defineStreamingMethod({
    name: 'browser.grab.watch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: BrowserTarget,
    handler: async (params, { runtime, caller, signal }, emit) =>
      runWithActiveRpcCaller(caller, () => runtime.browserGrabWatch(params, emit, signal))
  })
]
