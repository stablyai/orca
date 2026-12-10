// Pure setup state machine and display helpers for the Feishu/Lark connector dialog.
import {
  LARK_SETUP_TENANT_SCOPES,
  larkEndpoints,
  type ConnectorLarkAppStatus,
  type ConnectorLarkQrStartResult,
  type LarkRegion
} from '../../../../../shared/connector-bot-lark-contract'

export type LarkSetupStep =
  | { kind: 'region'; region: LarkRegion; error: string | null }
  | {
      kind: 'qr'
      region: LarkRegion
      session: ConnectorLarkQrStartResult
      expired: boolean
      error: string | null
    }
  | { kind: 'connected'; region: LarkRegion; app: ConnectorLarkAppStatus; error: string | null }
  | { kind: 'pending-admin'; region: LarkRegion; app: ConnectorLarkAppStatus; error: string | null }
  | { kind: 'manual'; region: LarkRegion; error: string | null }
  | {
      kind: 'manual-finish'
      region: LarkRegion
      app: ConnectorLarkAppStatus
      connectedAt: number
      pairingCode?: string
      firstMessageReceived: boolean
      error: string | null
    }
  | {
      kind: 'pairing'
      region: LarkRegion
      app: ConnectorLarkAppStatus
      pairingCode: string
      error: string | null
    }

export type LarkSetupEvent =
  | { type: 'pick_region'; region: LarkRegion }
  | { type: 'qr_started'; session: ConnectorLarkQrStartResult }
  | { type: 'qr_domain_switched'; region: LarkRegion }
  | { type: 'qr_expired' }
  | { type: 'qr_failed'; error: string }
  | { type: 'connected'; app: ConnectorLarkAppStatus }
  | { type: 'pending_admin'; app: ConnectorLarkAppStatus }
  | { type: 'pairing_needed'; app: ConnectorLarkAppStatus; pairingCode: string }
  | {
      type: 'manual_connected'
      app: ConnectorLarkAppStatus
      connectedAt: number
      pairingCode?: string
    }
  | { type: 'manual_pairing_code_updated'; pairingCode?: string }
  | { type: 'first_message_received'; app?: ConnectorLarkAppStatus }
  | { type: 'open_manual' }
  | { type: 'open_region' }
  | { type: 'not_you' }
  | { type: 'reset' }
  | { type: 'error'; error: string }

export const LARK_SETUP_ERR = {
  invalidCredentials: 'invalid_credentials',
  denied: 'denied',
  generic: 'generic'
} as const

// Lark international one-click creation is broken upstream (larksuite/cli#2873, #2949).
export const LARK_INTERNATIONAL_QR_ENABLED = false

export const larkRegionSupportsQr = (region: LarkRegion): boolean =>
  region === 'feishu' || LARK_INTERNATIONAL_QR_ENABLED

export const INITIAL_LARK_SETUP_STEP: LarkSetupStep = {
  kind: 'region',
  region: 'feishu',
  error: null
}

export function reduceLarkSetupStep(state: LarkSetupStep, event: LarkSetupEvent): LarkSetupStep {
  switch (event.type) {
    case 'pick_region':
      return state.kind === 'region' || state.kind === 'manual'
        ? { ...state, region: event.region, error: null }
        : state
    case 'qr_started':
      return {
        kind: 'qr',
        region: event.session.region,
        session: event.session,
        expired: false,
        error: null
      }
    case 'qr_domain_switched':
      return state.kind === 'qr' ? { ...state, region: event.region, error: null } : state
    case 'qr_expired':
      return state.kind === 'qr' ? { ...state, expired: true, error: null } : state
    case 'qr_failed':
      return state.kind === 'qr'
        ? { ...state, error: event.error }
        : { kind: 'region', region: state.region, error: event.error }
    case 'connected':
      return { kind: 'connected', region: event.app.region, app: event.app, error: null }
    case 'pending_admin':
      return { kind: 'pending-admin', region: event.app.region, app: event.app, error: null }
    case 'pairing_needed':
      return {
        kind: 'pairing',
        region: event.app.region,
        app: event.app,
        pairingCode: event.pairingCode,
        error: null
      }
    case 'manual_connected':
      return {
        kind: 'manual-finish',
        region: event.app.region,
        app: event.app,
        connectedAt: event.connectedAt,
        ...(event.pairingCode ? { pairingCode: event.pairingCode } : {}),
        firstMessageReceived: false,
        error: null
      }
    case 'manual_pairing_code_updated':
      return state.kind === 'manual-finish'
        ? {
            ...state,
            ...(event.pairingCode ? { pairingCode: event.pairingCode } : { pairingCode: undefined })
          }
        : state
    case 'first_message_received':
      return state.kind === 'manual-finish'
        ? {
            ...state,
            app: event.app ?? state.app,
            pairingCode: undefined,
            firstMessageReceived: true,
            error: null
          }
        : state
    case 'open_manual':
      return { kind: 'manual', region: state.region, error: null }
    case 'open_region':
    case 'not_you':
      return { kind: 'region', region: state.region, error: null }
    case 'reset':
      return INITIAL_LARK_SETUP_STEP
    case 'error':
      return { ...state, error: event.error }
  }
}

export const larkDeveloperConsoleUrl = (region: LarkRegion): string =>
  `${larkEndpoints(region).openApiBaseUrl}/app`

export const larkAppSettingsUrl = (region: LarkRegion, appId: string): string =>
  `${larkEndpoints(region).openApiBaseUrl}/app/${encodeURIComponent(appId)}`

export const larkAdminApprovalUrl = (region: LarkRegion, appId: string): string =>
  `${region === 'feishu' ? 'https://feishu.cn' : 'https://www.larksuite.com'}/admin/app/${encodeURIComponent(appId)}`

export const larkOpenAppUrl = (region: LarkRegion): string =>
  region === 'feishu' ? 'https://www.feishu.cn/messenger/' : 'https://www.larksuite.com/messenger/'

export const larkManualPermissionsJson = (): string =>
  JSON.stringify({ scopes: { tenant: [...LARK_SETUP_TENANT_SCOPES] } })

export const formatLarkPairingCommand = (code: string): string => `pair ${code}`
