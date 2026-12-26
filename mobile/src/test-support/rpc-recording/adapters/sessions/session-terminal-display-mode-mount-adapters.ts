import type * as UseMobileSessionTerminalStreamDisplayModule from '../../../../terminal/session/streaming/use-mobile-session-terminal-stream-display'
import { hookScreenMount } from '../../react-mounting/mounted-screen-tree'
import { mountFixture } from '../../react-mounting/recorder-fixture-shape'
import type { operationModuleLoader } from '../../module-mounting/operation-module-loader'
import type { MountAdapter } from '../../scenarios/recording-scenario'
import type { MobileDisplayMode } from '../../../../terminal/session/mobile-terminal-model'

const HANDLE = 'terminal-1'

// Scenario-declared viewport/token cells start empty to cover sends before measurement or token assignment.
// Record native-chat reconciliation choices as effects; the in-flight set is the toggle’s only local state.
export function sessionTerminalDisplayModeMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.terminal-display-mode': ({ client, effect }) => {
      const useStreamDisplay = modules.load<typeof UseMobileSessionTerminalStreamDisplayModule>(
        'mobile/src/terminal/session/streaming/use-mobile-session-terminal-stream-display.ts'
      ).useMobileSessionTerminalStreamDisplay

      const terminalModes = new Map<string, MobileDisplayMode>()
      const viewportRef: { current: { cols: number; rows: number } | null } = { current: null }
      const deviceTokenRef: { current: string | null } = { current: null }
      let display: ReturnType<typeof useStreamDisplay> | undefined
      const screen = hookScreenMount(() => {
        display = useStreamDisplay(
          mountFixture<Parameters<typeof useStreamDisplay>[0]>({
            route: {},
            connection: {
              client
            },
            tabState: {
              activeHandle: HANDLE
            },
            terminalState: {
              coveredStreamRevision: 0,
              terminalModes
            },
            connectionRefs: {
              deviceTokenRef
            },
            panes: {
              viewportRef
            },
            streams: {
              terminalUnsubsRef: { current: new Map() },
              subscribingHandlesRef: { current: new Set() },
              leaseOnlyHandlesRef: { current: new Set() },
              webReadyHandlesRef: { current: new Set([HANDLE]) }
            },
            selection: {
              activeSessionTab: { id: 'tab-1', type: 'terminal' }
            },
            nativeChat: {
              nativeChatInputLeaseReady: false,
              showNativeChat: false
            },
            subscriptions: {
              unsubscribeTerminal: (handle: string) => effect('unsubscribe-terminal', { handle })
            },
            terminalSubscriber: {
              subscribeToTerminal: (handle: string) => {
                effect('subscribe-terminal', { handle })
                return true
              }
            }
          })
        )
      }, effect)

      return {
        action(name, args) {
          if (name === 'mount') {
            deviceTokenRef.current = typeof args.deviceToken === 'string' ? args.deviceToken : null
            const viewport = args.viewport
            if (viewport !== undefined) {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scenario declares this argument as the `{cols, rows}` pair the hook forwards.
              viewportRef.current = viewport as { cols: number; rows: number } | null
            }
            for (const [handle, mode] of Object.entries(args.modes ?? {})) {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scenario declares the stored mode the toggle reads.
              terminalModes.set(handle, mode as MobileDisplayMode)
            }
            return screen.mount()
          }
          if (name === 'toggle') {
            return display!.toggleDisplayMode(String(args.handle ?? HANDLE))
          }
          throw new Error(`Unknown terminal display-mode action: ${name}`)
        },
        state: () => ({
          inFlight: [...(display?.toggleInFlightRef.current ?? [])].sort(),
          viewport: viewportRef.current,
          crash: screen.crash()
        }),
        dispose: screen.unmount
      }
    }
  }
}
