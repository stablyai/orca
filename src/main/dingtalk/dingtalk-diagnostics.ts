// Strict-allowlist redacted diagnostics for a DingTalk robot: no secrets, ids, names or message text.
import type { DingTalkStreamState } from '../../shared/connector-bot-dingtalk-contract'
import type { DingTalkApiErrorRecord } from './dingtalk-http'
import type { DingTalkStreamHistoryEntry } from './dingtalk-stream-manager'

const MAX_ENTRIES = 20
const KNOWN_PATH =
  /^\/(?:v1\.0\/[A-Za-z]+(?:\/[A-Za-z]+)*|app\/registration\/[a-z]+|session-webhook)$/

export type DingTalkDiagnosticsInput = {
  clientId: string
  streamState: DingTalkStreamState
  streamHistory: readonly DingTalkStreamHistoryEntry[]
  apiErrors: readonly DingTalkApiErrorRecord[]
  ownerBound: boolean
  memberCount: number
  cardsAvailable: boolean
  orcaVersion?: string
  platform?: NodeJS.Platform
}

export function maskDingTalkClientId(clientId: string): string {
  const id = clientId.trim()
  return id.length > 8 ? `${id.slice(0, 4)}****${id.slice(-4)}` : 'ding****'
}

/** Paths are kept only when they are a known API shape; anything else (an id, a URL) is dropped. */
function safePath(path: string): string {
  const bare = path.split('?')[0]
  return KNOWN_PATH.test(bare) ? bare : 'other'
}

const safeCode = (code: string | null): string | null =>
  code !== null && /^[A-Za-z0-9._-]{1,80}$/.test(code) ? code : null

export function buildDingTalkDiagnosticsBundle(input: DingTalkDiagnosticsInput) {
  return {
    connector: 'dingtalk',
    orcaVersion:
      input.orcaVersion ??
      process.env.ORCA_APP_VERSION ??
      process.env.npm_package_version ??
      'unknown',
    platform: input.platform ?? process.platform,
    clientId: maskDingTalkClientId(input.clientId),
    streamState: input.streamState,
    streamHistory: input.streamHistory
      .slice(-MAX_ENTRIES)
      .map((entry) => ({ at: entry.at, state: entry.state })),
    apiErrors: input.apiErrors.slice(-MAX_ENTRIES).map((entry) => ({
      at: entry.at,
      path: safePath(entry.path),
      httpStatus: entry.httpStatus,
      code: safeCode(entry.code)
    })),
    ownerBound: input.ownerBound,
    memberCount: input.memberCount,
    cards: input.cardsAvailable ? 'available' : 'unavailable'
  }
}
