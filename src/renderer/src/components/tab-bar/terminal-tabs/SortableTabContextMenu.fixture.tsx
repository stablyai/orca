import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_REGENERATE_NAME_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { FixtureCodeBackdrop } from '../../../component-fixtures/FixtureCodeBackdrop'
import { defineFixture, type ComponentFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { SortableTabContextMenu } from './SortableTabContextMenu'

const noop = (): void => {}

const chatStore: ComponentFixture['store'] = {
  unifiedTabsByWorktree: {
    'wt-1': [
      {
        id: 'tab-1',
        entityId: 'chat-1',
        groupId: 'group-1',
        worktreeId: 'wt-1',
        contentType: 'agent-session',
        executionHostId: 'local',
        label: 'Fix the login test',
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 0
      }
    ]
  }
}

function makeMenuFixture(
  color: string | null,
  options?: { nativeChat?: boolean; regenerating?: boolean }
) {
  const isNativeChat = options?.nativeChat === true
  const regenerating = options?.regenerating === true
  return defineFixture({
    width: 320,
    store: isNativeChat ? chatStore : undefined,
    setup: isNativeChat
      ? () => {
          setLocalRuntimeCapabilitiesForTests([
            STRUCTURED_AGENT_SESSION_REGENERATE_NAME_RUNTIME_CAPABILITY
          ])
          const runtime = window.api.runtime
          const subscribe = runtime.subscribe.bind(runtime)
          runtime.subscribe = async (request, onResponse) => {
            if (request.method !== 'agentSession.subscribeStatus') {
              return subscribe(request, onResponse)
            }
            setTimeout(() =>
              onResponse({
                id: 'fixture',
                ok: true,
                result: {
                  type: 'snapshot',
                  sessions: [],
                  namingActiveSessionIds: regenerating ? ['chat-1'] : [],
                  conversationNames: [
                    { sessionId: 'chat-1', conversationName: 'X response feedback' }
                  ]
                },
                _meta: { runtimeId: 'fixture' }
              })
            )
            return { unsubscribe: () => {}, sendBinary: () => {} }
          }
        }
      : undefined,
    render: () => (
      <ConfirmationDialogProvider>
        <div className="relative h-[420px] overflow-hidden bg-background">
          <FixtureCodeBackdrop />
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <button type="button" data-menu-trigger="">
                Tab
              </button>
            </ContextMenuTrigger>
            <SortableTabContextMenu
              open
              tab={{ id: 'tab-1', worktreeId: 'wt-1', color }}
              executionHostId={isNativeChat ? 'local' : undefined}
              unifiedTabId="tab-1"
              groupId="group-1"
              isActive
              tabCount={3}
              hasTabsToRight
              hasTabsToLeft={false}
              isPinned={false}
              canSplitTerminal={!isNativeChat}
              canContinueInTerminal={!isNativeChat}
              nativeChat={isNativeChat ? { sessionId: 'chat-1', agent: 'claude' } : undefined}
              onActivate={noop}
              onClose={noop}
              onCloseOthers={noop}
              onCloseToRight={noop}
              onCloseToLeft={noop}
              onRenameOpen={noop}
              onSetTabColor={noop}
              onTogglePin={noop}
              canDeleteChat={isNativeChat}
            />
          </ContextMenu>
        </div>
      </ConfirmationDialogProvider>
    ),
    interact: async (frame) => {
      const trigger = frame.querySelector<HTMLButtonElement>('[data-menu-trigger]')
      trigger?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 16, clientY: 8 })
      )
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  })
}

export const open = makeMenuFixture(null)
export const openWithSelectedEndColor = makeMenuFixture('#14b8a6')
export const nativeChatOpen = makeMenuFixture(null, { nativeChat: true })
export const nativeChatRegenerating = makeMenuFixture(null, {
  nativeChat: true,
  regenerating: true
})
