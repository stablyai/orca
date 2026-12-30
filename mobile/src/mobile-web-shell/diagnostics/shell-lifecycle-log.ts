import type { BridgeErrorCapture } from '../bridge/protocol/bridge-error-capture'
import { gateVerdict } from '../host-gates/mobile-web-shell-gates'
import type {
  MobileWebShellSession,
  MobileWebShellSessionEvent,
  MobileWebShellSessionState
} from '../session/mobile-web-shell-session-contract'
import type { ShellLifecycleLine } from './shell-lifecycle-line-recorder'
import { maskUserText } from './shell-log-path-masking'

const BUILD_ID_PREFIX_LENGTH = 8

// Arm per state identity; ready stalls count from activation, while the shorter ready deadline starts at document load.
export const SHELL_STALL_LOG_MS = 15_000

// Diagnostic-only facts must not affect reducer decisions.
export type ShellLogTrace = {
  readonly cacheReadFlow: number | null
  readonly openedFrom: 'download' | 'cache' | null
  // Repeated ready asks suggest init has not been accepted, but do not prove why.
  readonly readyAsks: number
  readonly documentLoaded: boolean
}

export const EMPTY_SHELL_LOG_TRACE: ShellLogTrace = {
  cacheReadFlow: null,
  openedFrom: null,
  readyAsks: 0,
  documentLoaded: false
}

export function traceShellStep(
  trace: ShellLogTrace,
  before: MobileWebShellSession,
  event: MobileWebShellSessionEvent,
  after: MobileWebShellSession
): ShellLogTrace {
  if ('flow' in event && event.flow !== before.flow) {
    return trace
  }
  switch (event.type) {
    case 'cache-read':
      return { ...trace, cacheReadFlow: event.flow }
    case 'activated':
      return {
        ...trace,
        readyAsks: 0,
        documentLoaded: false,
        openedFrom: before.state.kind === 'activating' ? before.state.source : null
      }
    case 'remounted':
    case 'document-started':
      return { ...trace, readyAsks: 0, documentLoaded: false }
    case 'document-loaded':
      return after.state.kind === 'ready' ? { ...trace, documentLoaded: true } : trace
    case 'page-ready':
      return after.state.kind === 'ready' ? { ...trace, readyAsks: trace.readyAsks + 1 } : trace
    case 'gates-changed':
    case 'manifest-read':
    case 'fetch-progress':
    case 'download-staged':
    case 'download-deferred':
    case 'download-failed':
    case 'shell-failed':
    case 'retry-pressed':
    case 'route-unsupported':
    case 'page-painted':
    case 'page-back-claim':
    case 'page-ready-deadline':
    case 'document-load-deadline':
    case 'layout-changed':
    case 'app-resumed':
    case 'update-swap':
      return trace
  }
}

// Use post-step trace; most reducer steps intentionally log nothing.
export function shellSessionStepLines(
  before: MobileWebShellSession,
  event: MobileWebShellSessionEvent,
  after: MobileWebShellSession,
  trace: ShellLogTrace
): ShellLifecycleLine[] {
  if ('flow' in event && event.flow !== before.flow) {
    return []
  }
  const lines = [...eventLines(before, event, trace)]
  const transition = transitionLine(before.state, after.state)
  if (transition !== null) {
    lines.push(transition)
  }
  return lines
}

export function shellStallLine(
  state: MobileWebShellSessionState,
  session: Pick<MobileWebShellSession, 'pagePainted' | 'pageReady' | 'gates' | 'flow'>,
  trace: ShellLogTrace
): ShellLifecycleLine | null {
  const seconds = `${SHELL_STALL_LOG_MS / 1000}s`
  switch (state.kind) {
    case 'checking': {
      const gates = session.gates === null ? 'none' : gateVerdict(session.gates).kind
      const cache = trace.cacheReadFlow === session.flow ? 'read' : 'unread'
      return stallLine(
        `Web shell: still checking host after ${seconds}`,
        `gates=${gates} cache=${cache}`
      )
    }
    case 'fetching':
      // Progress ticks rearm the timer, so expiry means no progress.
      return stallLine(
        `Web shell: download made no progress for ${seconds}`,
        `assets=${state.completedAssets}/${state.totalAssets} bytes=${state.receivedBytes}/${state.totalBytes}`
      )
    case 'activating':
      return stallLine(`Web shell: still activating after ${seconds}`, `source=${state.source}`)
    case 'ready':
      return session.pagePainted
        ? null
        : stallLine(
            `Web shell: page has not drawn after ${seconds}`,
            `build=${buildPrefix(state.buildId)} page ready=${yesNo(session.pageReady)} readyAsks=${trace.readyAsks} documentLoaded=${yesNo(trace.documentLoaded)}`
          )
    case 'route-unavailable':
    case 'wall':
    case 'failed':
    case 'offline':
      return null
  }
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

export function pageFaultLine(error: BridgeErrorCapture, contained = false): ShellLifecycleLine {
  return pageLine(
    'warn',
    contained ? 'Web shell: a row of the page failed' : 'Web shell: page faulted',
    pageFaultSummary(error)
  )
}

export function hostProfileUnreadableLine(): ShellLifecycleLine {
  return pageLine('warn', 'Web shell: host profile unreadable')
}

function eventLines(
  before: MobileWebShellSession,
  event: MobileWebShellSessionEvent,
  trace: ShellLogTrace
): ShellLifecycleLine[] {
  if (event.type === 'download-failed') {
    const code = event.cause.hostCode === null ? '' : ` code=${event.cause.hostCode}`
    return [
      flowLine('warn', 'Web shell: app download failed', `reason=${event.cause.reason}${code}`)
    ]
  }
  if (
    event.type === 'manifest-read' &&
    before.retryingSameBuildId === event.manifest.buildId &&
    before.cached?.buildId === event.manifest.buildId
  ) {
    return [
      flowLine(
        'info',
        'Web shell: host still serves the same build; skipping redownload',
        `build=${buildPrefix(event.manifest.buildId)}`
      )
    ]
  }
  if (before.state.kind !== 'ready') {
    return []
  }
  switch (event.type) {
    case 'shell-failed':
      return [
        pageLine(
          'warn',
          'Web shell: page load failed',
          `reason=${event.reason}${event.reclaimed === true ? ' reclaimed=yes' : ''}`
        )
      ]
    case 'route-unsupported':
      return [
        pageLine(
          'warn',
          'Web shell: page build does not support this route',
          `build=${buildPrefix(before.state.buildId)}`
        )
      ]
    case 'page-painted':
      // Keep one healthy-open line; activatedMs measures flow-to-activation, not flow-to-paint.
      return before.pagePainted
        ? []
        : [
            pageLine(
              'success',
              'Web shell: page painted',
              `source=${trace.openedFrom ?? 'unknown'} build=${buildPrefix(before.state.buildId)} activatedMs=${before.state.elapsedMs}`
            )
          ]
    case 'page-ready-deadline':
      return before.pageReady
        ? []
        : [pageLine('warn', 'Web shell: page never said ready before the deadline')]
    case 'document-load-deadline':
      return before.documentLoaded || before.pageReady
        ? []
        : [pageLine('warn', 'Web shell: document never finished loading before the deadline')]
    case 'update-swap':
      return [
        pageLine(
          'info',
          'Web shell: reopening on a newer build after resume',
          `from=${buildPrefix(before.state.buildId)}`
        )
      ]
    case 'app-resumed':
    case 'document-started':
    case 'document-loaded':
    case 'page-ready':
    case 'gates-changed':
    case 'cache-read':
    case 'manifest-read':
    case 'fetch-progress':
    case 'download-staged':
    case 'download-deferred':
    case 'activated':
    case 'remounted':
    case 'page-back-claim':
    case 'layout-changed':
    case 'retry-pressed':
      // Paint/stall details cover healthy signals without filling the bounded log.
      return []
  }
}

function transitionLine(
  before: MobileWebShellSessionState,
  after: MobileWebShellSessionState
): ShellLifecycleLine | null {
  if (before.kind === after.kind) {
    return null
  }
  switch (after.kind) {
    case 'checking':
      return flowLine('info', 'Web shell: checking host')
    case 'offline':
      return flowLine('warn', 'Web shell: host unreachable and no app cached')
    case 'fetching':
      return flowLine(
        'info',
        'Web shell: downloading app',
        `${after.totalAssets} assets, ${after.totalBytes} bytes`
      )
    case 'activating':
      return after.source === 'download'
        ? flowLine('info', 'Web shell: activating app', 'source=download')
        : null
    case 'ready':
      return null
    case 'route-unavailable':
      return flowLine('warn', 'Web shell: page does not serve this route')
    case 'wall': {
      const side = 'side' in after.verdict ? ` side=${after.verdict.side}` : ''
      return flowLine(
        'warn',
        'Web shell: blocked by version check',
        `reason=${after.verdict.reason}${side}`
      )
    }
    case 'failed': {
      const cause = after.detailKind ? ` cause=${after.detailKind}` : ''
      const sameBuild = after.sameBuildFailed ? ' sameBuild=yes' : ''
      return flowLine(
        'error',
        'Web shell: failed',
        `reason=${after.reason} retried=${after.retriedOnce ? 'yes' : 'no'}${cause}${sameBuild}`
      )
    }
  }
}

function buildPrefix(buildId: string): string {
  return buildId.slice(0, BUILD_ID_PREFIX_LENGTH)
}

function yesNo(value: boolean): string {
  return value ? 'yes' : 'no'
}

function flowLine(
  level: ShellLifecycleLine['level'],
  message: string,
  detail?: string
): ShellLifecycleLine {
  return { level, code: 'web-shell-flow', message, ...(detail === undefined ? {} : { detail }) }
}

function pageLine(
  level: ShellLifecycleLine['level'],
  message: string,
  detail?: string
): ShellLifecycleLine {
  return { level, code: 'web-shell-page', message, ...(detail === undefined ? {} : { detail }) }
}

function stallLine(message: string, detail: string): ShellLifecycleLine {
  return { level: 'warn', code: 'web-shell-stalled', message, detail }
}
