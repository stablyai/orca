import type { OrcaAdapter } from '../orca-adapter/adapter'
import { SlackGateActionHandler, type RecordSignedApproval } from './gate-actions'
import type { SlackMemberMap } from './member-map'
import { SlackNeedsYouMirror } from './needs-you-mirror'
import {
  SlackSocketModeClient,
  type SlackSocketEnvelope,
  type SlackWebSocketLike
} from './socket-client'

export const SLACK_SOCKET_MODE_FEATURE_FLAG = 'QUIBO_SLACK_SOCKET_MODE'

export type SlackIngressState =
  | { readonly enabled: false; readonly reason: string }
  | {
      readonly enabled: true
      readonly client: SlackSocketModeClient
      readonly mirror: SlackNeedsYouMirror
      readonly gateHandler: SlackGateActionHandler
    }

export type CreateSlackIngressOptions = {
  readonly env?: NodeJS.ProcessEnv
  readonly adapter: OrcaAdapter
  readonly memberMap: SlackMemberMap
  readonly recordSignedApproval: RecordSignedApproval
  readonly createWebSocket?: (url: string) => SlackWebSocketLike
  readonly fetchImpl?: typeof fetch
  readonly onEnvelope?: (envelope: SlackSocketEnvelope) => Promise<void> | void
}

/**
 * Feature-flagged Slack Socket Mode ingress entrypoint.
 * Disabled by default unless QUIBO_SLACK_SOCKET_MODE=1 AND both SLACK_APP_TOKEN and SLACK_BOT_TOKEN are present.
 */
export function createSlackSocketModeIngress(
  options: CreateSlackIngressOptions
): SlackIngressState {
  const env = options.env ?? process.env
  const flag = env[SLACK_SOCKET_MODE_FEATURE_FLAG]?.trim().toLowerCase()
  if (flag !== '1' && flag !== 'true') {
    return {
      enabled: false,
      reason: `Feature flag ${SLACK_SOCKET_MODE_FEATURE_FLAG} is off`
    }
  }

  const appToken = env.SLACK_APP_TOKEN?.trim()
  const botToken = env.SLACK_BOT_TOKEN?.trim()
  if (!appToken || !botToken) {
    return {
      enabled: false,
      reason: 'Missing SLACK_APP_TOKEN or SLACK_BOT_TOKEN'
    }
  }

  if (!options.createWebSocket) {
    return {
      enabled: false,
      reason: 'No WebSocket factory configured'
    }
  }

  const mirror = new SlackNeedsYouMirror({
    botToken,
    fetchImpl: options.fetchImpl
  })
  const gateHandler = new SlackGateActionHandler({
    adapter: options.adapter,
    memberMap: options.memberMap,
    recordSignedApproval: options.recordSignedApproval
  })
  const client = new SlackSocketModeClient({
    appToken,
    fetchImpl: options.fetchImpl,
    createWebSocket: options.createWebSocket,
    onEnvelope: options.onEnvelope ?? (() => undefined)
  })

  return {
    enabled: true,
    client,
    mirror,
    gateHandler
  }
}

export * from './member-map'
export * from './needs-you-mirror'
export * from './gate-actions'
export * from './socket-client'
