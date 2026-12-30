import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatMcpTrayOpenContext } from '../../mcp/native-chat-mcp-tray-open-context'
import { NativeChatMcpServersRow } from './NativeChatMcpServersRow'

function Lines(): React.JSX.Element {
  return (
    <NativeChatMcpTrayOpenContext value={() => {}}>
      <div className="native-chat-appearance space-y-2 bg-chat-pane p-4">
        <NativeChatMcpServersRow counts={{ connected: 3, needsAuth: 2, failed: 2 }} />
        <NativeChatMcpServersRow counts={{ connected: 0, needsAuth: 1, failed: 0 }} />
        <NativeChatMcpServersRow counts={{ connected: 7, needsAuth: 0, failed: 0 }} />
      </div>
    </NativeChatMcpTrayOpenContext>
  )
}

export const states = defineFixture({ width: 620, render: () => <Lines /> })
export const narrow = defineFixture({ width: 380, render: () => <Lines /> })
