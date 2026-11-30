import type { DownloadProgressFeed } from '../presentation/download-progress-feed'
import type { ShellPageFrame } from '../page-document/shell-page-frame'
import type { useMobileWebShellGates } from '../host-gates/use-mobile-web-shell-gates'
import type {
  MobileWebShellReportedFailure,
  MobileWebShellSessionState
} from './mobile-web-shell-session-contract'
import type { MobileWebShellNoticeView } from './use-shell-check-custody'

export type MobileWebShellSessionView = {
  readonly state: MobileWebShellSessionState
  // Publish before React commit so progress can advance while the JS thread is busy.
  readonly downloadProgress: DownloadProgressFeed
  readonly pageRoutes: readonly string[]
  readonly pageRouteGrants: readonly { pathname: string; grants: readonly string[] }[]
  readonly routeGrants: readonly string[]
  readonly ownsHostArea: boolean
  // Null until this connection's status opened the shown document's window; the bridge holds desktop-bound frames until then.
  readonly hostStatus: ReturnType<typeof useMobileWebShellGates>
  // Explain fallback beside the running page without replacing it.
  readonly noticeView: MobileWebShellNoticeView
  readonly dismissNotice: (epoch: number, id: number) => void
  readonly retry: () => void
  readonly reportShellFailure: (reason: MobileWebShellReportedFailure, reclaimed?: boolean) => void
  readonly reportDocumentStarted: () => void
  readonly reportDocumentLoaded: () => void
  readonly reportPageReady: () => void
  readonly reportPagePainted: () => void
  readonly reportPageBackClaim: (claimed: boolean) => void
  // The page's answer to a return from the background: whether it may reload onto a newer build now.
  readonly reportSwapSafe: (safe: boolean, round: number) => void
  // Project document facts into React state: page-ready alone changes no session-state identity to trigger a render.
  readonly pageReady: boolean
  // Project paint for the same reason: the ready state itself does not change.
  readonly pageFrame: ShellPageFrame
  // Project Back claims so claim-only events still rerender.
  readonly backClaimed: boolean
}
