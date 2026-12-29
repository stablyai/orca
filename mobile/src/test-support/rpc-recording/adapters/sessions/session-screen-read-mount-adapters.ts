import type * as UseMobileSessionDocumentReadersModule from '../../../../files/session-documents/use-mobile-session-document-readers'
import type * as UseMobileSessionTerminalListModule from '../../../../terminal/session/inventory/use-mobile-session-terminal-list'
import { hookMount, performHookAction } from '../../react-mounting/hook-mount'
import type {
  FileDocState,
  MarkdownDocState
} from '../../../../files/session-documents/session-document-state'
import type { MobileSessionTab } from '../../../../session/tabs/mobile-session-tabs'
import type { TerminalRecord } from '../../../../terminal/session/inventory/mobile-terminal-records'
import { mountFixture } from '../../react-mounting/recorder-fixture-shape'
import type { MountAdapter } from '../../scenarios/recording-scenario'
import type { operationModuleLoader } from '../../module-mounting/operation-module-loader'
import type * as MobileNativeChatStopModule from '../../../../session/native-chat/composer/delivery/use-mobile-native-chat-stop'

const WORKSPACE = 'workspace-1'
const HANDLE = 'terminal-1'
const DEVICE_TOKEN = 'device-token-1'

// Supply only destructured model fields; a complete invented session model would introduce state no scenario observes.
export function sessionScreenReadMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'session.tab-documents': ({ client }) => {
      const useReaders = modules.load<typeof UseMobileSessionDocumentReadersModule>(
        'mobile/src/files/session-documents/use-mobile-session-document-readers.ts'
      ).useMobileSessionDocumentReaders
      let markdownDocs = new Map<string, MarkdownDocState>()
      let fileDocs = new Map<string, FileDocState>()
      let readers: ReturnType<typeof useReaders>
      const hook = hookMount(() => {
        readers = useReaders(
          mountFixture<Parameters<typeof useReaders>[0]>({
            route: {
              worktreeId: WORKSPACE
            },
            connection: {
              client
            },
            tabState: {},
            documents: {
              markdownDocsRef: {
                get current() {
                  return markdownDocs
                }
              },
              setMarkdownDocs: (update) => {
                markdownDocs = typeof update === 'function' ? update(markdownDocs) : update
              },
              setFileDocs: (update) => {
                fileDocs = typeof update === 'function' ? update(fileDocs) : update
              }
            }
          })
        )
      })
      hook.mount()
      return {
        action(name) {
          if (name === 'markdown') {
            return performHookAction(() =>
              readers.readMarkdownTab(
                mountFixture<Parameters<typeof readers.readMarkdownTab>[0]>({
                  type: 'markdown',
                  id: 'tab-md',
                  relativePath: 'docs/readme.md',
                  isDirty: false
                })
              )
            )
          }
          throw new Error(`Unknown document action: ${name}`)
        },
        state: () => ({
          markdown: Object.fromEntries(markdownDocs),
          file: Object.fromEntries(fileDocs)
        }),
        dispose: hook.unmount
      }
    },
    'session.terminal-inventory': ({ client, effect }) => {
      const useList = modules.load<typeof UseMobileSessionTerminalListModule>(
        'mobile/src/terminal/session/inventory/use-mobile-session-terminal-list.ts'
      ).useMobileSessionTerminalList
      let terminals: TerminalRecord[] = []
      const terminalsRef: { current: TerminalRecord[] } = { current: [] }
      const sessionTabsRef: { current: MobileSessionTab[] } = { current: [] }
      const unsubs = new Map<string, () => void>([[HANDLE, () => {}]])
      let listModel: ReturnType<typeof useList>
      const hook = hookMount(() => {
        listModel = useList(
          mountFixture<Parameters<typeof useList>[0]>({
            route: {
              hostId: 'host-1',
              worktreeId: WORKSPACE
            },
            connection: {
              client
            },
            tabState: {
              sessionTabsRef
            },
            terminalState: {
              setTerminals: (update) => {
                terminals = typeof update === 'function' ? update(terminals) : update
              },
              terminalsRef,
              setTerminalKeyboardMetrics: () => {},
              setTerminalModes: () => {}
            },
            streams: {
              ptyModesRef: { current: new Map() },
              terminalCwdRef: { current: new Map() },
              subscribeSeqRef: { current: new Map() },
              initialModesSeenRef: { current: new Set() },
              webReadyHandlesRef: { current: new Set() },
              terminalRefs: { current: new Map() },
              terminalUnsubsRef: { current: unsubs },
              viewportResubscribeBudgetRef: {
                current: {
                  forget: (handle: string) => effect('forget-viewport-budget', { handle }),
                  notifyListedHandles: () => {}
                }
              }
            },
            selection: {
              activeHandleRef: { current: HANDLE }
            },
            nativeChat: {
              showNativeChatRef: { current: false }
            },
            subscriptions: {
              unsubscribeTerminal: (handle: string) => effect('unsubscribe-terminal', { handle })
            },
            streamDisplay: {
              nativeChatStream: { notifyListedHandles: () => {} }
            }
          })
        )
      })
      hook.mount()
      return {
        action: (name) =>
          performHookAction(() =>
            listModel.fetchTerminals(name === 'no-empty' ? { allowEmptyLoaded: false } : {})
          ),
        state: () => ({ terminals, known: terminalsRef.current }),
        dispose: hook.unmount
      }
    },
    'session.native-chat-stop': ({ client, effect }) => {
      const useStop = modules.load<typeof MobileNativeChatStopModule>(
        'mobile/src/session/native-chat/composer/delivery/use-mobile-native-chat-stop.ts'
      ).useMobileNativeChatStop
      const errors: string[] = []
      let stop: () => void
      let enabled = true
      const hook = hookMount(() => {
        stop = useStop(
          mountFixture<Parameters<typeof useStop>[0]>({
            client,
            enabled,
            handleRef: { current: HANDLE },
            deviceTokenRef: { current: DEVICE_TOKEN },
            // OpenCode is the agent whose Stop sends the paced second Escape these recordings pin.
            agentRef: { current: 'opencode' },
            streamIdentity: 'stream-1',
            cancelPending: () => effect('cancel-pending', {}),
            onSendError: (message: string) => errors.push(message)
          })
        )
      })
      hook.mount()
      return {
        action(name) {
          if (name === 'stop') {
            return performHookAction(() => stop())
          }
          if (name === 'leave') {
            enabled = false
            return hook.update()
          }
          throw new Error(`Unknown stop action: ${name}`)
        },
        state: () => ({ errors: [...errors] }),
        dispose: hook.unmount
      }
    }
  }
}
