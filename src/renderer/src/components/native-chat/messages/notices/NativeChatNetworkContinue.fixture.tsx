import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatTextBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'
import {
  NativeChatOrcaStopContext,
  type NativeChatOrcaStopView
} from './native-chat-orca-stop-context'

const ROW = 'network-error'
const block: NativeChatTextBlock = {
  type: 'text',
  tone: 'error',
  text: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
  providerFrame: {
    provider: 'claude',
    kind: 'result',
    payload: { head: '{"is_error":true}', byteLength: 17, digest: 'fixture', truncated: false }
  }
}

function view(overrides: Partial<NativeChatOrcaStopView>): NativeChatOrcaStopView {
  return {
    hostLabel: null,
    remoteHost: false,
    continueAvailable: false,
    offeredTurnItemId: null,
    continueNow: () => {},
    usageLimitTurnItemId: null,
    continueUsageLimit: () => {},
    ...overrides
  }
}

function Row({ stopView }: { stopView: NativeChatOrcaStopView }): React.JSX.Element {
  return (
    <div className="p-4">
      <NativeChatOrcaStopContext.Provider value={stopView}>
        <NativeChatNoticeRow agentName="Claude" block={block} messageId={ROW} />
      </NativeChatOrcaStopContext.Provider>
    </div>
  )
}

/** Before: an older error row, or a host without this change. */
export const lostConnectionOlderRow = defineFixture({
  width: 600,
  render: () => <Row stopView={view({})} />
})

/** After: the latest turn's row offers Continue and waits to continue by itself. */
export const lostConnectionWaiting = defineFixture({
  width: 600,
  render: () => (
    <Row
      stopView={view({
        networkFailureRowId: ROW,
        continueNetworkFailure: () => {},
        networkAutoWaiting: true,
        cancelNetworkAutoContinue: () => {}
      })}
    />
  )
})

/** After "Don't continue", or for a chat on a paired server: Continue only. */
export const lostConnectionManual = defineFixture({
  width: 600,
  render: () => (
    <Row stopView={view({ networkFailureRowId: ROW, continueNetworkFailure: () => {} })} />
  )
})
