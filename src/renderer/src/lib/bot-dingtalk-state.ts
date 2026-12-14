import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  DINGTALK_CONNECTOR_OFF,
  type DingTalkConnectorState,
  type DingTalkCredentials
} from '../../../shared/connector-bot-dingtalk-contract'
import { connectorHostCall as call } from './bot-connector-host-calls'
import { createConnectorHostState } from './connector-host-state'

export function botDingTalkCalls(hostId: ExecutionHostId) {
  return {
    state: () => call<DingTalkConnectorState[]>(hostId, 'bots.dingtalk.state'),
    connect: (botId: string, credentials: DingTalkCredentials) =>
      call<undefined>(hostId, 'bots.dingtalk.connectManual', { botId, ...credentials }),
    disconnect: (botId: string) => call<undefined>(hostId, 'bots.dingtalk.disconnect', { botId }),
    diagnostics: () => call<{ json: string }>(hostId, 'bots.dingtalk.diagnostics')
  }
}

export type DingTalkView =
  | { status: 'loading' | 'off' }
  | { status: 'failed'; error: string }
  | { status: 'ready'; apps: DingTalkConnectorState[] }

const state = createConnectorHostState<DingTalkView>({
  loading: { status: 'loading' },
  ask: async (hostId) => {
    try {
      const result = await botDingTalkCalls(hostId).state()
      return result.ok
        ? { status: 'ready', apps: result.value }
        : result.error === DINGTALK_CONNECTOR_OFF
          ? { status: 'off' }
          : { status: 'failed', error: result.error }
    } catch {
      return { status: 'failed', error: BOT_SLACK_DESKTOP_ERRORS.failed }
    }
  },
  shape: (view) => (view.status === 'ready' ? JSON.stringify(view.apps) : null),
  returnUrl: () => null,
  followBotsSettings: () => true
})

export const useBotDingTalk = state.useView
export const refreshBotDingTalk = state.refresh
