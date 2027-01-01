// Pure setup state machine and display helpers for the Feishu/Lark connector dialog.
import {
  LARK_CONNECT_ERRORS,
  LARK_FIND_COLLEAGUES_SCOPES,
  LARK_SETUP_TENANT_SCOPES,
  larkAppOfKey,
  larkEndpoints,
  type ConnectorLarkAppStatus,
  type ConnectorLarkQrStartResult,
  type LarkRegion
} from '#shared/connector-bot-lark-contract'

export type LarkAppAlreadyLinkedError = {
  code: typeof LARK_SETUP_ERR.appAlreadyLinked
  where: 'local' | 'unknown' | { host: string }
}

/** Errors whose copy quotes the reason the host gave. */
type LarkDetailedSetupError = {
  code: typeof LARK_SETUP_ERR.apiRefused | typeof LARK_SETUP_ERR.invalidEndpointSetting
  detail: string
}

export type LarkSetupError = string | LarkAppAlreadyLinkedError | LarkDetailedSetupError

export type LarkSetupStep =
  | { kind: 'region'; region: LarkRegion; error: LarkSetupError | null }
  | {
      kind: 'qr'
      region: LarkRegion
      session: ConnectorLarkQrStartResult | null
      expired: boolean
      error: LarkSetupError | null
    }
  | {
      kind: 'connected'
      region: LarkRegion
      app: ConnectorLarkAppStatus
      error: LarkSetupError | null
    }
  | {
      kind: 'pending-admin'
      region: LarkRegion
      app: ConnectorLarkAppStatus
      error: LarkSetupError | null
    }
  | {
      kind: 'pending-enable'
      region: LarkRegion
      app: ConnectorLarkAppStatus
      error: LarkSetupError | null
    }
  | { kind: 'manual'; region: LarkRegion; error: LarkSetupError | null }
  | {
      kind: 'manual-finish'
      region: LarkRegion
      app: ConnectorLarkAppStatus
      connectedAt: number
      pairingCode?: string
      error: LarkSetupError | null
    }

export type LarkSetupEvent =
  | { type: 'pick_region'; region: LarkRegion }
  | { type: 'qr_starting'; region: LarkRegion }
  | { type: 'qr_started'; session: ConnectorLarkQrStartResult }
  | { type: 'qr_domain_switched'; region: LarkRegion }
  | { type: 'qr_expired' }
  | { type: 'qr_failed'; error: LarkSetupError }
  | { type: 'connected'; app: ConnectorLarkAppStatus }
  | { type: 'pending_admin'; app: ConnectorLarkAppStatus }
  | { type: 'pending_enable'; app: ConnectorLarkAppStatus }
  | {
      type: 'manual_connected'
      app: ConnectorLarkAppStatus
      connectedAt: number
      pairingCode?: string
    }
  | { type: 'manual_pairing_code_updated'; pairingCode?: string }
  | { type: 'manual_socket_changed'; wsState: ConnectorLarkAppStatus['wsState'] }
  | { type: 'open_manual' }
  | { type: 'open_region' }
  | { type: 'not_you' }
  | { type: 'reset' }
  | { type: 'clear_error' }
  | { type: 'error'; error: LarkSetupError }

export const LARK_SETUP_ERR = {
  invalidCredentials: 'invalid_credentials',
  denied: 'denied',
  appAlreadyLinked: 'app_already_linked',
  ...LARK_CONNECT_ERRORS,
  generic: 'generic'
} as const

export function larkHostSetupError(res: { error: string; detail?: string }): LarkSetupError {
  return res.detail &&
    (res.error === LARK_SETUP_ERR.apiRefused || res.error === LARK_SETUP_ERR.invalidEndpointSetting)
    ? { code: res.error, detail: res.detail }
    : res.error
}

/** The reason a malformed endpoint setting on the host blocks setup, else null. */
export const larkEndpointSettingReason = (error: LarkSetupError | null): string | null =>
  typeof error === 'object' && error?.code === LARK_SETUP_ERR.invalidEndpointSetting
    ? error.detail
    : null

export function isLarkAppAlreadyLinkedError(error: LarkSetupError | null): boolean {
  return (
    error === LARK_SETUP_ERR.appAlreadyLinked ||
    (typeof error === 'object' && error !== null && error.code === LARK_SETUP_ERR.appAlreadyLinked)
  )
}

/** An older host makes a code for Lark that Lark's page calls expired. */
export const larkRegionSupportsQr = (region: LarkRegion, hostScansLark: boolean): boolean =>
  region === 'feishu' || hostScansLark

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
    case 'qr_starting':
      return { kind: 'qr', region: event.region, session: null, expired: false, error: null }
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
      // No code was made and a new one can't help, so there is nothing for the QR step to show.
      return state.kind === 'qr' && larkEndpointSettingReason(event.error) === null
        ? { ...state, error: event.error }
        : { kind: 'region', region: state.region, error: event.error }
    case 'connected':
      return { kind: 'connected', region: event.app.region, app: event.app, error: null }
    case 'pending_admin':
      return { kind: 'pending-admin', region: event.app.region, app: event.app, error: null }
    case 'pending_enable':
      return { kind: 'pending-enable', region: event.app.region, app: event.app, error: null }
    case 'manual_connected':
      return {
        kind: 'manual-finish',
        region: event.app.region,
        app: event.app,
        connectedAt: event.connectedAt,
        ...(event.pairingCode ? { pairingCode: event.pairingCode } : {}),
        error: null
      }
    case 'manual_pairing_code_updated':
      return state.kind === 'manual-finish'
        ? {
            ...state,
            ...(event.pairingCode ? { pairingCode: event.pairingCode } : { pairingCode: undefined })
          }
        : state
    case 'manual_socket_changed':
      return state.kind === 'manual-finish'
        ? { ...state, app: { ...state.app, wsState: event.wsState } }
        : state
    case 'open_manual':
      return { kind: 'manual', region: state.region, error: null }
    case 'open_region':
    case 'not_you':
      return { kind: 'region', region: state.region, error: null }
    case 'reset':
      return INITIAL_LARK_SETUP_STEP
    case 'clear_error':
      return state.error === null ? state : { ...state, error: null }
    case 'error':
      return { ...state, error: event.error }
  }
}

export const larkDeveloperConsoleUrl = (region: LarkRegion, serverAddress?: string): string =>
  `${serverAddress ? `https://${serverAddress}` : larkEndpoints(region).openApiBaseUrl}/app`

export function larkAppSettingsUrl(region: LarkRegion, appKey: string): string {
  const { appId, serverAddress } = larkAppOfKey(appKey)
  return `${larkDeveloperConsoleUrl(region, serverAddress)}/${encodeURIComponent(appId)}`
}

export const larkAppPermissionsUrl = (region: LarkRegion, appKey: string): string =>
  `${larkAppSettingsUrl(region, appKey)}/auth`

/** The same page with what searching for colleagues needs already filled in. */
export const larkFindColleaguesUrl = (region: LarkRegion, appKey: string): string =>
  `${larkAppPermissionsUrl(region, appKey)}?q=${LARK_FIND_COLLEAGUES_SCOPES.join(',')}&op_from=openapi&token_type=tenant`

/** None for a company's own server: where its admin pages are is not known. */
export const larkAdminApprovalUrl = (region: LarkRegion, appKey: string): string | null =>
  larkAppOfKey(appKey).serverAddress
    ? null
    : `${region === 'feishu' ? 'https://feishu.cn' : 'https://www.larksuite.com'}/admin/app/${encodeURIComponent(appKey)}`

export const larkOpenAppUrl = (region: LarkRegion): string =>
  region === 'feishu' ? 'https://www.feishu.cn/messenger/' : 'https://www.larksuite.com/messenger/'

export const larkManualPermissionsJson = (): string =>
  JSON.stringify({ scopes: { tenant: [...LARK_SETUP_TENANT_SCOPES] } })

export const formatLarkPairingCommand = (code: string): string => `pair ${code}`

/** The name people DM or @mention in Feishu/Lark: the Lark app's own name, falling back to the Orca agent name. */
export function larkAppDisplayName(
  appBotName: string | undefined,
  fallbackBotName: string,
  liveBotName?: string
): string {
  return liveBotName?.trim() || appBotName?.trim() || fallbackBotName
}
