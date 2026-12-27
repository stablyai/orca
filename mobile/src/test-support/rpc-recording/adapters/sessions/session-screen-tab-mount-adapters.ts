import type * as UseMobileSessionContentCreateActionsModule from '../../../../session/use-mobile-session-content-create-actions'
import { toastContent, type ToastContent } from '../../../../components/feedback/toast-content'
import type * as UseMobileSessionCloseActionsModule from '../../../../session/tabs/use-mobile-session-close-actions'
import { hookMount, performHookAction } from '../../react-mounting/hook-mount'
import type { MobileSessionTab } from '../../../../session/tabs/mobile-session-tabs'
import type { TerminalRecord } from '../../../../terminal/session/inventory/mobile-terminal-records'
import { mountFixture } from '../../react-mounting/recorder-fixture-shape'
import type { MountAdapter } from '../../scenarios/recording-scenario'
import type { operationModuleLoader } from '../../module-mounting/operation-module-loader'

const WORKSPACE = 'workspace-1'
const HANDLE = 'terminal-1'

// Project the real tab list so refused closes cannot masquerade as successful local erasure.
export function sessionScreenTabMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.content-create': ({ client, effect }) => {
      const useCreate = modules.load<typeof UseMobileSessionContentCreateActionsModule>(
        'mobile/src/session/use-mobile-session-content-create-actions.ts'
      ).useMobileSessionContentCreateActions
      let creatingBrowser: { pageId: string; isLink: boolean } | null = null
      let creatingMarkdown = false
      let createError = ''
      let screencastSupported = true
      const pendingBrowserFocusPageIdRef: { current: string | null } = { current: null }
      let actions: ReturnType<typeof useCreate>
      const timers: ReturnType<typeof setTimeout>[] = []
      const hook = hookMount(() => {
        actions = useCreate(
          mountFixture<Parameters<typeof useCreate>[0]>({
            route: {
              worktreeId: WORKSPACE
            },
            connection: {
              client
            },
            tabState: {
              tabSwitchSeqRef: { current: 0 }
            },
            creation: {
              setCreatingBrowser: (value) => {
                creatingBrowser = typeof value === 'function' ? value(creatingBrowser) : value
              },
              creatingMarkdown,
              setCreatingMarkdown: (value) => {
                creatingMarkdown = typeof value === 'function' ? value(creatingMarkdown) : value
              },
              setCreateError: (value) => {
                createError = typeof value === 'function' ? value(createError) : value
              }
            },
            selection: {
              pendingBrowserFocusPageIdRef,
              handleCreateBrowserRef: { current: () => Promise.resolve(false) },
              linkTabRef: { current: { pageId: null, onShow: null } }
            },
            hostFeatures: {
              browserScreencastSupportedRef: { current: screencastSupported }
            },
            feedback: {
              scheduleDelayedAction: (callback: () => void, delayMs: number) => {
                timers.push(setTimeout(callback, delayMs))
              },
              showToast: (toast: string | ToastContent) =>
                effect('toast', { message: toastContent(toast).message })
            },
            tabReconciliation: {
              fetchSessionTabs: () => {
                effect('fetch-session-tabs', {})
                return Promise.resolve()
              },
              fetchPendingBrowserSessionTabs: () => {
                effect('fetch-pending-browser-tabs', {})
                return Promise.resolve()
              }
            }
          })
        )
      })
      hook.mount()
      return {
        action(name, args) {
          if (name === 'unsupported') {
            screencastSupported = false
            return hook.update()
          }
          return performHookAction(() =>
            name === 'markdown'
              ? actions.handleCreateMarkdownNote()
              : actions.handleCreateBrowser(String(args.url ?? 'https://example.com'))
          )
        },
        state: () => ({
          creatingBrowser: creatingBrowser !== null,
          creatingMarkdown,
          createError,
          pendingBrowserFocusPageId: pendingBrowserFocusPageIdRef.current
        }),
        dispose: () => {
          for (const timer of timers) {
            clearTimeout(timer)
          }
          hook.unmount()
        }
      }
    },
    'session.tab-close': ({ client, effect }) => {
      const useClose = modules.load<typeof UseMobileSessionCloseActionsModule>(
        'mobile/src/session/tabs/use-mobile-session-close-actions.ts'
      ).useMobileSessionCloseActions
      const terminalTab = mountFixture<Extract<MobileSessionTab, { type: 'terminal' }>>({
        id: 'tab-1',
        type: 'terminal',
        title: 'Terminal',
        terminal: HANDLE,
        isActive: true
      })
      let terminals: TerminalRecord[] = [{ handle: HANDLE, title: 'Terminal', isActive: true }]
      const terminalsRef = { current: terminals }
      const sessionTabsRef = { current: [terminalTab] }
      let sessionTabs: MobileSessionTab[] = sessionTabsRef.current
      let activeHandle: string | null = HANDLE
      const activeHandleRef: { current: string | null } = { current: HANDLE }
      let actions: ReturnType<typeof useClose>
      const hook = hookMount(() => {
        actions = useClose(
          mountFixture<Parameters<typeof useClose>[0]>({
            route: {
              worktreeId: WORKSPACE
            },
            connection: {
              client
            },
            tabState: {
              sessionTabsRef,
              setSessionTabs: (update) => {
                sessionTabs = typeof update === 'function' ? update(sessionTabs) : update
              },
              closedTabTombstonesRef: { current: new Map() },
              setActiveHandle: (value) => {
                activeHandle = typeof value === 'function' ? value(activeHandle) : value
              },
              setActiveSessionTabId: () => {},
              activeSessionTabIdRef: { current: 'tab-1' },
              selectedSessionTabIdRef: { current: 'tab-1' }
            },
            terminalState: {
              terminalsRef,
              setTerminals: (update) => {
                terminals = typeof update === 'function' ? update(terminals) : update
              },
              closingTerminalTabsRef: { current: new Set() },
              terminalRowHandlesRef: { current: new Map() }
            },
            documents: {},
            sheets: {},
            streams: {
              terminalRefs: { current: new Map() }
            },
            selection: {
              activeHandleRef,
              activeSessionTabTypeRef: { current: 'terminal' },
              pendingSelectionRef: { current: null },
              pendingBrowserFocusPageIdRef: { current: null }
            },
            feedback: {
              showToast: (toast: string | ToastContent) =>
                effect('toast', { message: toastContent(toast).message })
            },
            subscriptions: {
              unsubscribeTerminal: (handle: string) => effect('unsubscribe-terminal', { handle })
            },
            terminalSubscriber: {
              subscribeToTerminal: (handle: string) => {
                effect('subscribe-terminal', { handle })
                return true
              }
            },
            terminalList: {},
            tabApplication: {},
            tabReconciliation: {
              forgetLastSessionTab: () => {}
            },
            tabSwitching: {}
          })
        )
      })
      hook.mount()
      return {
        action(name) {
          if (name === 'close-terminal') {
            return performHookAction(() =>
              actions.handleCloseTerminal({ handle: HANDLE, title: 'Terminal', isActive: true })
            )
          }
          if (name === 'close-tab') {
            return performHookAction(() => actions.handleCloseSessionTab(terminalTab))
          }
          throw new Error(`Unknown tab close action: ${name}`)
        },
        state: () => ({ terminals, sessionTabs, activeHandle }),
        dispose: hook.unmount
      }
    }
  }
}
