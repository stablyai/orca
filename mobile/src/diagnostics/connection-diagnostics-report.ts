import { isTailscaleEndpoint } from '../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import { clampUtf8TextPrefix } from '../../../src/shared/text/utf8-byte-limits'
import type {
  ConnectionLogEntry,
  MobileConnectionDiagnosticPath
} from './connection/connection-log-types'
import type { ConnectionState } from '../transport/connection/connection-state'
import { normalizeHostAppVersion } from '../host-descriptors/host-app-version'
import { formatEndpoint } from './host-reachability'
import { diagnoseConnection } from './connection-diagnostics-analysis'
import { describeRecentDrops } from './connection-recent-drops'
import type { Translate } from '../i18n/mobile-i18n'
import { redactConnectionLogEntry, redactConnectionLogText } from './connection-log-redaction'
import type { MobileRelayCredentialBundle } from '../host-credentials/mobile-relay-credential-bundle'

const MAX_EVENT_LINE_BYTES = 2 * 1024
const EVENT_TRUNCATION_MARKER = ' … [truncated]'

const englishReportTranslate: Translate = (_key, fallback, options) =>
  options
    ? fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ''))
    : fallback

// Include endpoints, connection state, attempts, versions and lifecycle history in one shareable report.
export function buildConnectionDiagnosticsReport(args: {
  hostName: string
  endpoint: string
  state: ConnectionState
  reconnectAttempts: number
  lastConnectedAt: number | null
  platform: string
  appVersion: string
  desktopAppVersion?: string | null
  entries: readonly ConnectionLogEntry[]
  appEntries?: readonly ConnectionLogEntry[]
  activePath?: MobileConnectionDiagnosticPath
  pendingPath?: MobileConnectionDiagnosticPath | null
  bridgeProtocolVersion: number
  // Undefined for hosts without Relay; null when Relay is set up but no credential could be read.
  relayCredential?: MobileRelayCredentialBundle | null
  nowMs?: number
}): string {
  const now = args.nowMs ?? Date.now()
  const entries = mergeHistory(args.entries, args.appEntries ?? []).map(redactConnectionLogEntry)
  const diagnosis = diagnoseConnection(
    {
      endpoint: args.endpoint,
      state: args.state,
      activePath: args.activePath,
      pendingPath: args.pendingPath,
      entries
    },
    englishReportTranslate
  )
  const lines: string[] = []
  lines.push('Orca Mobile connection diagnostics')
  lines.push(`Generated: ${new Date(now).toISOString()}`)
  lines.push(`App: Orca Mobile ${args.appVersion} · ${args.platform}`)
  lines.push(`Bridge protocol: ${args.bridgeProtocolVersion}`)
  const desktopAppVersion =
    args.state === 'connected' ? normalizeHostAppVersion(args.desktopAppVersion) : null
  lines.push(
    `Host Orca version: ${desktopAppVersion ?? (args.state === 'connected' ? 'unknown' : 'unknown (not currently connected)')}`
  )
  lines.push(`Host: ${redactConnectionLogText(args.hostName)}`)
  lines.push(
    `Endpoint: ${formatEndpoint(args.endpoint)}${isTailscaleEndpoint(args.endpoint) ? ' (Tailscale)' : ''}`
  )
  lines.push(`State: ${args.state} (reconnect attempts: ${args.reconnectAttempts})`)
  if (args.activePath) {
    lines.push(
      `Path: active=${args.activePath}${args.pendingPath ? `; recovery=${args.pendingPath}` : ''}`
    )
  }
  if (args.relayCredential !== undefined) {
    lines.push(formatRelayCredential(args.relayCredential, now))
  }
  lines.push(
    args.lastConnectedAt == null
      ? 'Last connected: never this session'
      : `Last connected: ${new Date(args.lastConnectedAt).toISOString()} (${formatAgo(now - args.lastConnectedAt)} ago)`
  )
  const drops = describeRecentDrops(entries, now)
  lines.push(...drops.lines)
  lines.push('')
  if (args.state === 'connected' && drops.unstableCount !== null) {
    lines.push(
      `Likely cause: Connected now, but the connection dropped ${drops.unstableCount} times in the last 10 minutes.`
    )
    lines.push('Next step: Share this report; the drops are listed above.')
  } else {
    lines.push(`Likely cause: ${diagnosis.likelyCause}`)
    lines.push(`Next step: ${diagnosis.nextStep}`)
  }
  lines.push('')
  lines.push(formatConnectionLogHistory(entries))
  return lines.join('\n')
}

// Compare only the heads of the two streams. A clock reset must never reorder either log.
function mergeHistory(
  host: readonly ConnectionLogEntry[],
  app: readonly ConnectionLogEntry[]
): ConnectionLogEntry[] {
  const merged: ConnectionLogEntry[] = []
  let next = 0
  for (const entry of host) {
    while (next < app.length && app[next]!.ts < entry.ts) {
      merged.push(app[next++]!)
    }
    merged.push(entry)
  }
  return merged.concat(app.slice(next))
}

export function formatConnectionLogHistory(entries: readonly ConnectionLogEntry[]): string {
  const lines: string[] = []
  if (entries.length === 0) {
    lines.push('No connection events recorded.')
  } else {
    lines.push(`Recent connection history (${entries.length} events, oldest first):`)
    for (const rawEntry of entries) {
      const entry = redactConnectionLogEntry(rawEntry)
      const repeats = entry.repeatCount
        ? ` (×${entry.repeatCount} since ${new Date(entry.firstTs ?? entry.ts).toISOString()})`
        : ''
      const detail = `${repeats}${entry.detail ? ` — ${entry.detail}` : ''}`
      const evidence = [entry.code, entry.path].filter(Boolean).join(' · ')
      lines.push(
        truncateUtf8WithMarker(
          `${new Date(entry.ts).toISOString()} [${entry.level}]${evidence ? ` [${evidence}]` : ''} ${entry.message}${detail}`,
          MAX_EVENT_LINE_BYTES,
          EVENT_TRUNCATION_MARKER
        )
      )
    }
  }
  return lines.join('\n')
}

// Past Date's range toISOString throws, which would fail the whole report.
const MAX_DATE_MS = 8.64e15

// Versions, expiries and pending state only: never the tokens or hashes.
function formatRelayCredential(bundle: MobileRelayCredentialBundle | null, now: number): string {
  if (!bundle) {
    return 'Relay credential: none'
  }
  const lease = (credential: { version: number; expiresAt: number }) =>
    `v${credential.version} ${credential.expiresAt > now ? 'expires' : 'expired'} ${new Date(Math.min(credential.expiresAt, MAX_DATE_MS)).toISOString()}`
  return [
    `Relay credential: current ${lease(bundle.current)}`,
    bundle.grace ? `grace ${lease(bundle.grace)}` : 'no grace',
    `pending ${bundle.pending ? 'yes' : 'no'}`
  ].join('; ')
}

function truncateUtf8WithMarker(value: string, maxBytes: number, marker: string): string {
  if (new TextEncoder().encode(value).byteLength <= maxBytes) {
    return value
  }
  const markerBytes = new TextEncoder().encode(marker).byteLength
  return `${clampUtf8TextPrefix(value, maxBytes - markerBytes)}${marker}`
}

function formatAgo(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) {
    return `${seconds}s`
  }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return `${minutes}m ${seconds % 60}s`
  }
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}
