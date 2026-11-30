import { ResizeHandle } from '../../../pane-resize/PaneSplitResizeHandle'
import type { ChatTabPane } from '@/lib/workspace/tabs/chat-tab-layout'
import { resizeChatTabPane } from '@/lib/workspace/tabs/chat-tab-layout-state'

export function ChatTabPaneTree({
  pane,
  worktreeId,
  renderChat
}: {
  pane: ChatTabPane
  worktreeId: string
  renderChat: (tabId: string) => React.ReactNode
}): React.ReactNode {
  if (pane.type === 'leaf') {
    return renderChat(pane.tabId)
  }

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
      style={{ flexDirection: pane.direction === 'horizontal' ? 'row' : 'column' }}
    >
      <div
        className="relative flex min-h-0 min-w-0 overflow-hidden"
        style={{ flex: `${pane.ratio} 1 0%` }}
      >
        <ChatTabPaneTree pane={pane.first} worktreeId={worktreeId} renderChat={renderChat} />
      </div>
      <ResizeHandle
        direction={pane.direction}
        thin
        onResizeStart={() => {}}
        onRatioChange={(ratio) => resizeChatTabPane(worktreeId, pane.id, ratio)}
      />
      <div
        className="relative flex min-h-0 min-w-0 overflow-hidden"
        style={{ flex: `${1 - pane.ratio} 1 0%` }}
      >
        <ChatTabPaneTree pane={pane.second} worktreeId={worktreeId} renderChat={renderChat} />
      </div>
    </div>
  )
}
