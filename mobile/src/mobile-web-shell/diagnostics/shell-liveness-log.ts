import {
  maskMobileDiagnosticRouteKind,
  redactMobileDiagnosticId
} from '../../terminal/session/terminal-diagnostic-redaction'
import type { BridgeErrorCapture } from '../bridge/protocol/bridge-error-capture'
import type { MobileWebShellSession } from '../session/mobile-web-shell-session-contract'
import type { ShellLifecycleLine } from './shell-lifecycle-line-recorder'
import { maskUserText } from './shell-log-path-masking'

const BUILD_ID_PREFIX_LENGTH = 8

export type ShellLivenessProbeLogKind = 'sent' | 'acked' | 'timed-out'

export type ShellLivenessLogFacts = {
  readonly sessionId: string
  readonly buildId: string
  readonly probeId: string
  readonly pageReady: boolean
  readonly pagePainted: boolean
  readonly routePathname: string
  readonly connState: string
  readonly outcomeBefore?: string
  readonly outcomeAfter?: string
}

function buildPrefix(buildId: string): string {
  return buildId.slice(0, BUILD_ID_PREFIX_LENGTH)
}

function yesNo(value: boolean): string {
  return value ? 'yes' : 'no'
}

function pageLine(
  level: ShellLifecycleLine['level'],
  message: string,
  detail?: string
): ShellLifecycleLine {
  return { level, code: 'web-shell-page', message, ...(detail === undefined ? {} : { detail }) }
}

export function shellLivenessProbeLine(
  kind: ShellLivenessProbeLogKind,
  facts: ShellLivenessLogFacts
): ShellLifecycleLine {
  const session = redactMobileDiagnosticId(facts.sessionId) ?? 'none'
  const build = buildPrefix(facts.buildId)
  const probe = redactMobileDiagnosticId(facts.probeId) ?? 'none'
  const route = maskMobileDiagnosticRouteKind(facts.routePathname)
  const outcome =
    facts.outcomeBefore && facts.outcomeAfter
      ? ` outcome=${facts.outcomeBefore}->${facts.outcomeAfter}`
      : ''
  const detail =
    `session=${session} build=${build} probe=${probe} ` +
    `pageReady=${yesNo(facts.pageReady)} pagePainted=${yesNo(facts.pagePainted)} ` +
    `route=${route} conn=${facts.connState}${outcome}`
  if (kind === 'timed-out') {
    return pageLine('warn', 'Web shell: foreground liveness probe timed out', detail)
  }
  return pageLine(
    'info',
    kind === 'sent'
      ? 'Web shell: foreground liveness probe sent'
      : 'Web shell: foreground liveness probe acknowledged',
    detail
  )
}

export function shellRecoveryDiagnosticDetail(
  before: MobileWebShellSession,
  after: MobileWebShellSession
): string {
  const ready = before.state.kind === 'ready' ? before.state : null
  const session = redactMobileDiagnosticId(ready?.sessionId) ?? 'none'
  const build = ready ? buildPrefix(ready.buildId) : 'none'
  const route = maskMobileDiagnosticRouteKind(before.routePathname)
  const conn = before.gates?.reachability ?? 'none'
  const outcomeAfter =
    after.state.kind === 'ready'
      ? after.autoRemountedOnce && !before.autoRemountedOnce
        ? 'auto-remount'
        : 'ready'
      : after.state.kind
  return (
    `session=${session} build=${build} ` +
    `pageReady=${yesNo(before.pageReady)} pagePainted=${yesNo(before.pagePainted)} ` +
    `route=${route} conn=${conn} outcome=${before.state.kind}->${outcomeAfter}`
  )
}

export function pageFaultSummary(error: BridgeErrorCapture): string {
  const firstLine = (error.message.split(/\r?\n/, 1)[0] ?? '').trim()
  const category = error.category.trim()
  if (firstLine === '') {
    return maskUserText(category)
  }
  const summary =
    category === '' || firstLine.startsWith(`${category}:`)
      ? firstLine
      : `${category}: ${firstLine}`
  return maskUserText(summary)
}

export function pageFaultLine(error: BridgeErrorCapture): ShellLifecycleLine {
  return pageLine('warn', 'Web shell: page faulted', pageFaultSummary(error))
}

export function hostProfileUnreadableLine(): ShellLifecycleLine {
  return pageLine('warn', 'Web shell: host profile unreadable')
}
