// Pure setup state machine for the DingTalk connector dialog: QR or manual credentials, then owner pairing.
import type {
  ConnectorDingTalkAppStatus,
  ConnectorDingTalkQrStartResult
} from '../../../../../shared/connector-bot-dingtalk-contract'

export type DingTalkSetupStep =
  | { kind: 'start'; error: string | null }
  | {
      kind: 'qr'
      session: ConnectorDingTalkQrStartResult
      expired: boolean
      error: string | null
    }
  | { kind: 'manual'; error: string | null }
  | { kind: 'pair'; app: ConnectorDingTalkAppStatus; pairingCode?: string; error: string | null }
  | { kind: 'connected'; app: ConnectorDingTalkAppStatus; error: string | null }

export type DingTalkSetupEvent =
  | { type: 'qr_started'; session: ConnectorDingTalkQrStartResult }
  | { type: 'qr_expired' }
  | { type: 'qr_failed'; error: string }
  | { type: 'linked'; app: ConnectorDingTalkAppStatus; pairingCode?: string }
  | { type: 'paired'; app: ConnectorDingTalkAppStatus }
  /** The host's latest view of the robot while the pair step waits: its connection and current code. */
  | { type: 'pair_updated'; app: ConnectorDingTalkAppStatus }
  | { type: 'open_manual' }
  | { type: 'open_start' }
  | { type: 'reset' }
  | { type: 'error'; error: string }

export const DINGTALK_SETUP_ERR = {
  invalidCredentials: 'invalid_credentials',
  alreadyLinked: 'app_already_linked',
  denied: 'denied',
  generic: 'generic'
} as const

export const INITIAL_DINGTALK_SETUP_STEP: DingTalkSetupStep = { kind: 'start', error: null }

export const formatDingTalkPairingCommand = (code: string): string => `pair ${code}`

export function reduceDingTalkSetupStep(
  state: DingTalkSetupStep,
  event: DingTalkSetupEvent
): DingTalkSetupStep {
  switch (event.type) {
    case 'qr_started':
      return { kind: 'qr', session: event.session, expired: false, error: null }
    case 'qr_expired':
      return state.kind === 'qr' ? { ...state, expired: true, error: null } : state
    case 'qr_failed':
      return state.kind === 'qr'
        ? { ...state, error: event.error }
        : { kind: 'start', error: event.error }
    case 'linked':
      // A robot made by QR or pasted by hand still needs its owner to say who they are in DingTalk.
      return event.app.ownerStaffId
        ? { kind: 'connected', app: event.app, error: null }
        : {
            kind: 'pair',
            app: event.app,
            ...(event.pairingCode ? { pairingCode: event.pairingCode } : {}),
            error: null
          }
    case 'paired':
      return { kind: 'connected', app: event.app, error: null }
    case 'pair_updated':
      // The host's code replaces the shown one, including none once this hour's codes are used up.
      return state.kind === 'pair'
        ? {
            kind: 'pair',
            app: event.app,
            ...(event.app.pairingCode ? { pairingCode: event.app.pairingCode } : {}),
            error: state.error
          }
        : state
    case 'open_manual':
      return { kind: 'manual', error: null }
    case 'open_start':
    case 'reset':
      return INITIAL_DINGTALK_SETUP_STEP
    case 'error':
      return { ...state, error: event.error }
  }
}
