import type * as UseMobileSessionAccessorySelectionModule from '../../../../terminal/session/accessory-keys/use-mobile-session-accessory-selection'
import { toastContent, type ToastContent } from '../../../../components/feedback/toast-content'
import type * as UseMobileTerminalPasteModule from '../../../../terminal/session/input-controls/use-mobile-terminal-paste'
import type * as UseMobileSessionTerminalSendActionsModule from '../../../../terminal/session/input-controls/use-mobile-session-terminal-send-actions'
import type * as MobileTerminalOperations from '../../../../terminal/host-operations/mobile-terminal-operations'
import { hookScreenMount } from '../../react-mounting/mounted-screen-tree'
import { mountFixture } from '../../react-mounting/recorder-fixture-shape'
import type { operationModuleLoader } from '../../module-mounting/operation-module-loader'
import type { MountAdapter, MountContext } from '../../scenarios/recording-scenario'
import type { TerminalModes } from '../../../../terminal/webview/terminal-webview-contract'

const HANDLE = 'terminal-1'
const DEVICE_TOKEN = 'device-token-1'
const WORKTREE = 'repo-a::/tmp/repo-a'
const PTY_MODES: TerminalModes = {
  bracketedPasteMode: true,
  altScreen: false,
  mouseTrackingMode: 'none',
  sgrMouseMode: false,
  sgrMousePixelsMode: false,
  applicationCursorKeysMode: false,
  kittyKeyboardFlags: 0,
  modifyOtherKeys: 0
}

// Use the real draft store and per-recording pasteboard so refused sends restore recorded input.
// Only clipboard text is driven; image/canvas/file-system behavior is outside this oracle.
// The screen boundary records effect crashes as outcomes.
export function sessionTerminalInputMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.terminal-clipboard': (context) => mountTerminalClipboard(modules, context),
    'session.terminal-input-send': (context) => mountTerminalInputSend(modules, context)
  }
}

function mountTerminalClipboard(
  modules: ReturnType<typeof operationModuleLoader>,
  { client, effect }: MountContext
) {
  const useAccessorySelection = modules.load<typeof UseMobileSessionAccessorySelectionModule>(
    'mobile/src/terminal/session/accessory-keys/use-mobile-session-accessory-selection.ts'
  ).useMobileSessionAccessorySelection
  const useTerminalPaste = modules.load<typeof UseMobileTerminalPasteModule>(
    'mobile/src/terminal/session/input-controls/use-mobile-terminal-paste.ts'
  ).useMobileTerminalPaste
  const { terminalInputSend } = modules.load<typeof MobileTerminalOperations>(
    'mobile/src/terminal/host-operations/mobile-terminal-operations.ts'
  )

  const ptyModesRef = { current: new Map([[HANDLE, PTY_MODES]]) }
  let selection: ReturnType<typeof useAccessorySelection> | undefined
  let paste: ReturnType<typeof useTerminalPaste> | undefined
  let connectionId: unknown = 'unresolved'
  let pasteOutcome: unknown = 'unpasted'

  const screen = hookScreenMount(() => {
    const model = useAccessorySelection(
      mountFixture<Parameters<typeof useAccessorySelection>[0]>({
        route: {
          worktreeId: WORKTREE,
          isFloatingWorkspaceRoute: false
        },
        connection: {
          client,
          connState: 'connected'
        },
        tabState: {},
        terminalState: {
          setCanPaste: (value) => effect('can-paste', { value }),
          setSelectModeActive: (value) => effect('select-mode', { value })
        },
        connectionRefs: {},
        streams: {
          terminalRefs: { current: new Map() },
          ptyModesRef
        },
        selection: {
          activeHandleRef: { current: HANDLE }
        },
        liveInput: {},
        deferredActions: {},
        feedback: {
          showToast: (toast: string | ToastContent, durationMs?: number) =>
            effect('toast', {
              message: toastContent(toast).message,
              durationMs: durationMs ?? null
            })
        },
        subscriptions: {},
        terminalSend: {}
      })
    )
    selection = model
    paste = useTerminalPaste(
      mountFixture<Parameters<typeof useTerminalPaste>[0]>({
        sendTerminalUserInput: terminalInputSend.request,
        activeHandle: HANDLE,
        activeHandleRef: { current: HANDLE },
        activeSessionTabTypeRef: { current: 'terminal' },
        canSend: true,
        client,
        clientRef: { current: client },
        connStateRef: { current: 'connected' },
        deviceTokenRef: { current: DEVICE_TOKEN },
        flushPendingLiveInputBeforeExternalSend: (handle: string) => {
          effect('flush-live-input', { handle })
          return Promise.resolve(true)
        },
        getActiveWorktreeConnectionId: () => model.getActiveWorktreeConnectionId(),
        onError: () => {
          pasteOutcome = 'error'
        },
        onStart: () => undefined,
        onSuccess: () => {
          pasteOutcome = 'sent'
        },
        ptyModesRef,
        refreshCanPaste: () => effect('refresh-can-paste', {}),
        showToast: (toast: string | ToastContent, durationMs?: number) =>
          effect('toast', { message: toastContent(toast).message, durationMs: durationMs ?? null })
      })
    )
  }, effect)

  return {
    action(name: string, args: Record<string, unknown>) {
      if (name === 'mount') {
        return screen.mount()
      }
      if (name === 'copy') {
        return selection!.handleSelectionCopy(HANDLE, String(args.text ?? 'echo hi'))
      }
      if (name === 'paste') {
        return paste!()
      }
      if (name === 'connection') {
        return selection!.getActiveWorktreeConnectionId().then(
          (value: unknown) => {
            connectionId = value
            return value
          },
          (error: unknown) => {
            connectionId = error instanceof Error ? error.message : String(error)
            throw error
          }
        )
      }
      throw new Error(`Unknown terminal clipboard action: ${name}`)
    },
    state: () => ({ connectionId, pasteOutcome, crash: screen.crash() }),
    dispose: () => screen.unmount()
  }
}

function mountTerminalInputSend(
  modules: ReturnType<typeof operationModuleLoader>,
  { client, effect }: MountContext
) {
  const useSendActions = modules.load<typeof UseMobileSessionTerminalSendActionsModule>(
    'mobile/src/terminal/session/input-controls/use-mobile-session-terminal-send-actions.ts'
  ).useMobileSessionTerminalSendActions
  const { terminalInputSend } = modules.load<typeof MobileTerminalOperations>(
    'mobile/src/terminal/host-operations/mobile-terminal-operations.ts'
  )

  const activeHandleRef = { current: HANDLE }
  const activeSessionTab = {
    type: 'terminal' as const,
    id: 'tab-1',
    title: 'claude',
    terminal: HANDLE,
    launchAgent: 'claude' as const,
    isActive: true
  }
  let actions: ReturnType<typeof useSendActions> | undefined
  let liveAccepted: unknown = 'unsent'

  const screen = hookScreenMount(() => {
    actions = useSendActions(
      mountFixture<Parameters<typeof useSendActions>[0]>({
        connection: {
          client
        },
        tabState: {
          activeHandle: HANDLE
        },
        connectionRefs: {
          deviceTokenRef: { current: DEVICE_TOKEN },
          clientRef: { current: client },
          connStateRef: { current: 'connected' }
        },
        streams: {
          terminalRefs: { current: new Map() },
          ptyModesRef: { current: new Map([[HANDLE, PTY_MODES]]) }
        },
        selection: {
          activeSessionTab,
          activeHandleRef,
          activeSessionTabTypeRef: { current: 'terminal' }
        },
        liveInput: {
          canSend: true,
          liveInputRef: { current: null },
          liveInputFocusTimerRef: { current: null },
          sendLiveTerminalInputRef: { current: null }
        },
        deferredActions: {
          sessionTabActionSheetKeyboardHideSubRef: { current: null },
          sessionTabActionSheetRequestSeqRef: { current: 0 }
        },
        feedback: {
          showToast: (toast: string | ToastContent, durationMs?: number) =>
            effect('toast', {
              message: toastContent(toast).message,
              durationMs: durationMs ?? null
            })
        },
        nativeChat: {
          getSendCompletionGeneration: () => 0
        },
        terminalWebview: {
          sendTerminalOrderedInput: terminalInputSend.request
        },
        hostSettings: {}
      })
    )
  }, effect)

  return {
    action(name: string, args: Record<string, unknown>) {
      if (name === 'mount') {
        return screen.mount()
      }
      if (name === 'live') {
        return actions!
          .sendLiveTerminalInput(HANDLE, String(args.bytes ?? 'ls'))
          .then((value: unknown) => {
            liveAccepted = value
            return value
          })
      }
      throw new Error(`Unknown terminal input send action: ${name}`)
    },
    state: () => ({
      liveAccepted,
      crash: screen.crash()
    }),
    dispose: () => screen.unmount()
  }
}
