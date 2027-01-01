// Strict-allowlist redacted diagnostics exporter for Feishu/Lark connections.
import {
  larkAppOfKey,
  type LarkGroupMsgStatus,
  type LarkRegion
} from '#shared/connector-bot-lark-contract'
import type { LarkApiErrorRecord } from './lark-rest-client'
import type { LarkWsConnectionState, LarkWsHistoryEntry } from './lark-ws-manager'

const MAX_HISTORY_ENTRIES = 20
const MAX_API_ERRORS = 20

type LarkDiagnosticsInput = {
  region: LarkRegion
  appId: string
  wsState: LarkWsConnectionState
  wsHistory: readonly LarkWsHistoryEntry[]
  apiErrors: readonly LarkApiErrorRecord[]
  groupMsgStatus?: LarkGroupMsgStatus
  orcaVersion?: string
  platform?: NodeJS.Platform
}

type LarkDiagnosticsBundle = {
  region: LarkRegion
  orcaVersion: string
  platform: string
  appId: string
  wsState: LarkWsConnectionState
  wsHistory: { at: number; state: LarkWsConnectionState }[]
  apiErrors: { at: number; path: string; httpStatus: number; code: number | null }[]
  groupMsgStatus: LarkGroupMsgStatus
}

export function maskLarkAppId(appId: string): string {
  const trimmed = larkAppOfKey(appId.trim()).appId
  return trimmed.length > 8 ? `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}` : 'cli_****'
}

const LARK_ID_SEGMENT_RE = /(?<=\/)(?:om|oc|ou|on|omt|cli|file|img)_[A-Za-z0-9_-]+(?=\/|$)/g

function sanitizePath(rawPath: string): string {
  const qIndex = rawPath.indexOf('?')
  const withoutQuery = qIndex === -1 ? rawPath : rawPath.slice(0, qIndex)
  return withoutQuery
    .replace(/\/resources\/[^/]+/g, '/resources/:id')
    .replace(LARK_ID_SEGMENT_RE, ':id')
}

/** Builds a strictly allowlisted, secret-free JSON bundle safe to attach to bug reports. */
export function buildLarkDiagnosticsBundle(input: LarkDiagnosticsInput): LarkDiagnosticsBundle {
  return {
    region: input.region,
    orcaVersion:
      input.orcaVersion ??
      process.env.ORCA_APP_VERSION ??
      process.env.npm_package_version ??
      'unknown',
    platform: input.platform ?? process.platform,
    appId: maskLarkAppId(input.appId),
    wsState: input.wsState,
    wsHistory: input.wsHistory.slice(-MAX_HISTORY_ENTRIES).map((entry) => ({
      at: entry.at,
      state: entry.state
    })),
    apiErrors: input.apiErrors.slice(-MAX_API_ERRORS).map((entry) => ({
      at: entry.at,
      path: sanitizePath(entry.path),
      httpStatus: entry.httpStatus,
      code: entry.code
    })),
    groupMsgStatus: input.groupMsgStatus ?? 'unknown'
  }
}
