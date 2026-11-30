import type * as UseMobileSessionTerminalInputModule from '../../../../terminal/session/input-controls/use-mobile-session-terminal-input'
import { toastContent, type ToastContent } from '../../../../components/feedback/TransientToast'
import type * as MobileTerminalOperations from '../../../../terminal/host-operations/mobile-terminal-operations'
import { hookScreenMount } from '../../react-mounting/mounted-screen-tree'
import { mountFixture } from '../../react-mounting/recorder-fixture-shape'
import type { operationModuleLoader } from '../../module-mounting/operation-module-loader'
import type { MountAdapter } from '../../scenarios/recording-scenario'
import type { TerminalModes } from '../../../../terminal/webview/terminal-webview-contract'
import type {
  TerminalGestureInputBucket,
  TerminalGestureInputQueue
} from '../../../../terminal/session/mobile-terminal-model'
import type { TerminalRecord as Terminal } from '../../../../terminal/session/inventory/mobile-terminal-records'

const HANDLE = 'terminal-1'
const DEVICE_TOKEN = 'device-token-1'
const WHEEL_REPORT = '[<64;10;5M'
const PTY_MODES: TerminalModes = {
  bracketedPasteMode: false,
  altScreen: false,
  mouseTrackingMode: 'any',
  sgrMouseMode: true,
  sgrMousePixelsMode: false,
  applicationCursorKeysMode: false,
  kittyKeyboardFlags: 0,
  modifyOtherKeys: 0
}

// Record send/clear outcomes and queue accounting without a WebView; local clear rendering is outside this oracle.
export function sessionTerminalGestureMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.terminal-gesture-input': ({ client, effect }) => {
      const useTerminalInput = modules.load<typeof UseMobileSessionTerminalInputModule>(
        'mobile/src/terminal/session/input-controls/use-mobile-session-terminal-input.ts'
      ).useMobileSessionTerminalInput

      const { terminalInputSend } = modules.load<typeof MobileTerminalOperations>(
        'mobile/src/terminal/host-operations/mobile-terminal-operations.ts'
      )

      const buckets = { current: new Map<string, TerminalGestureInputBucket>() }
      const queues = { current: new Map<string, TerminalGestureInputQueue>() }
      const inFlight = { current: new Set<string>() }
      let input: ReturnType<typeof useTerminalInput> | undefined
      const screen = hookScreenMount(() => {
        input = useTerminalInput(
          mountFixture<Parameters<typeof useTerminalInput>[0]>({
            client,
            sendTerminalOrderedInput: terminalInputSend.request,
            connState: 'connected',
            activeHandle: HANDLE,
            clientRef: { current: client },
            connStateRef: { current: 'connected' },
            deviceTokenRef: { current: DEVICE_TOKEN },
            activeHandleRef: { current: HANDLE },
            activeSessionTabTypeRef: { current: 'terminal' },
            ptyModesRef: { current: new Map([[HANDLE, PTY_MODES]]) },
            terminalGestureInputBucketsRef: buckets,
            terminalGestureInputQueuesRef: queues,
            terminalGestureInputInFlightRef: inFlight,
            liveInputRef: { current: null },
            liveInputFocusTimerRef: { current: null },
            terminalUnsubsRef: { current: new Map([[HANDLE, () => {}]]) },
            hostQueryReplyInputSupportedRef: { current: false },
            hostProgramStatusSupportedRef: { current: false },
            clearPendingLiveInputCommit: () => {},
            getTerminalRef: () => undefined,
            unsubscribeTerminal: (handle) => effect('terminal-unsubscribe', { handle }),
            subscribeToTerminal: (handle) => {
              effect('terminal-subscribe', { handle })
              return true
            },
            showToast: (toast: string | ToastContent, durationMs?: number) =>
              effect('toast', {
                message: toastContent(toast).message,
                durationMs: durationMs ?? null
              })
          })
        )
      }, effect)

      return {
        action(name, args) {
          if (name === 'mount') {
            return screen.mount()
          }
          if (name === 'gesture') {
            return input!.handleTerminalInput(HANDLE, String(args.bytes ?? WHEEL_REPORT))
          }
          if (name === 'clear') {
            const target: Terminal = { handle: HANDLE, title: 'zsh', isActive: true }
            return input!.handleClearTerminal(target)
          }
          throw new Error(`Unknown terminal gesture action: ${name}`)
        },
        state: () => ({
          queuedSequences: queues.current.get(HANDLE)?.sequenceCount ?? null,
          queuedBytes: queues.current.get(HANDLE)?.bytes ?? null,
          inFlight: inFlight.current.has(HANDLE),
          bucketTokens: buckets.current.get(HANDLE)?.tokens ?? null,
          crash: screen.crash()
        }),
        dispose: () => screen.unmount()
      }
    }
  }
}
