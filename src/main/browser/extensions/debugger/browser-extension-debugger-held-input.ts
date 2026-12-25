import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { acquireElectronDebugger } from '../../cdp/debugger/electron-debugger-lease'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import { cdpPointerStateFor } from '../../cdp/input/cdp-pointer-input'
import {
  cdpPointerButtonMask,
  normalizeCdpPointerButton
} from '../../cdp/input/cdp-pointer-targets'
import {
  dispatchPageKeyEvent,
  isEmbeddedGuest,
  pageInputRouteUnavailableError
} from '../../cdp/input/guest-direct-key-input'
import { resolveFocusedFrameRoute } from '../../cdp/input/guest-focused-frame-route'
import {
  readRecord,
  readString,
  type GuestSessionCdpSender
} from '../../cdp/input/guest-frame-input-sessions'
import {
  runWithInputDeliveryFence,
  type FencedHeldInput
} from '../../cdp/input/input-delivery-fence'
import { isDebuggableUrl } from './browser-extension-debugger-policy'

export const HELD_INPUT_CLEANUP_TIMEOUT_MS = 1_000

export type ReleaseHeldInputFn = (
  contents: Electron.WebContents,
  release: FencedHeldInput,
  extensionId: string
) => Promise<unknown>

async function assertFrameDebuggable(
  sendRoot: GuestSessionCdpSender,
  extensionId: string,
  frameSessionId: string
): Promise<void> {
  const info = await sendRoot('Target.getTargetInfo', {}, frameSessionId)
  const url = readString(readRecord(info, 'targetInfo'), 'url') ?? ''
  if (!url || !isDebuggableUrl(extensionId, url)) {
    throw new Error('Cannot send input to the focused frame')
  }
}

/**
 * Releases held key/pointer/touch input owned by a retiring extension attachment without mutating
 * Orca's agent pointer button mask, Remote CLI host press records, or restricted pages/frames.
 */
export async function releaseDebuggerHeldInput(
  contents: Electron.WebContents,
  release: FencedHeldInput,
  extensionId = ''
): Promise<unknown> {
  const assertTargetAllowed = (): void => {
    if (contents.isDestroyed() || !isDebuggableUrl(extensionId, contents.getURL())) {
      throw new Error('Cannot access contents of this page')
    }
  }
  assertTargetAllowed()
  const sendRoot: GuestSessionCdpSender = (method, params, sessionId) =>
    sendGuestCdpCommand(contents, method, params, sessionId)
  const lease = acquireElectronDebugger(contents)
  try {
    return await runWithInputDeliveryFence(assertTargetAllowed, async () => {
      if (release.method === 'Input.dispatchKeyEvent') {
        if (!isEmbeddedGuest(contents)) {
          const route = await resolveFocusedFrameRoute(contents, sendRoot)
          if (route.kind === 'unknown' || (route.kind === 'widget' && route.unconfirmed)) {
            throw pageInputRouteUnavailableError()
          }
          if (route.kind === 'session') {
            await assertFrameDebuggable(sendRoot, extensionId, route.sessionId)
          }
          assertTargetAllowed()
        }
        const sendChecked: GuestSessionCdpSender = async (method, params, sessionId) => {
          if (method.startsWith('Input.')) {
            assertTargetAllowed()
            if (sessionId) {
              await assertFrameDebuggable(sendRoot, extensionId, sessionId)
            }
          }
          return sendRoot(method, params, sessionId)
        }
        return dispatchPageKeyEvent(contents, release.params, sendChecked, () =>
          browserManager.guardUserFocusForAgentInput(contents.id)
        )
      }
      assertTargetAllowed()
      if (release.method !== 'Input.dispatchMouseEvent') {
        return sendRoot(release.method, release.params)
      }
      const button = normalizeCdpPointerButton(
        String(release.releaseButton ?? release.params.button)
      )
      const agentButtons = cdpPointerStateFor(contents, 'agent').buttons
      if ((agentButtons & cdpPointerButtonMask(button)) !== 0) {
        // Orca's agent currently holds this same button; neither mutate its mask nor cancel its drag.
        return {}
      }
      const result = await sendRoot(release.method, {
        ...release.params,
        buttons: agentButtons
      })
      if (agentButtons === 0) {
        await sendRoot('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: -1,
          y: -1,
          button: 'none',
          buttons: 0
        }).catch(() => {})
      }
      return result
    })
  } finally {
    lease.release()
  }
}

export async function flushDebuggerHeldInputs(input: {
  contents: Electron.WebContents
  extensionId: string
  heldInputs: Map<string, FencedHeldInput>
  isHeldByPeer: (inputId: string) => boolean
  releaseHeldInput?: ReleaseHeldInputFn
  timeoutMs: number
}): Promise<void> {
  const { contents, extensionId, heldInputs, isHeldByPeer, releaseHeldInput, timeoutMs } = input
  if (
    heldInputs.size === 0 ||
    !releaseHeldInput ||
    contents.isDestroyed() ||
    !contents.debugger.isAttached()
  ) {
    return
  }
  const pending = [...heldInputs.entries()]
  heldInputs.clear()
  await withTimeout(
    (async () => {
      for (const [inputId, release] of pending) {
        if (isHeldByPeer(inputId) || contents.isDestroyed() || !contents.debugger.isAttached()) {
          continue
        }
        await releaseHeldInput(contents, release, extensionId).catch(() => {})
      }
    })(),
    timeoutMs,
    undefined
  )
}
