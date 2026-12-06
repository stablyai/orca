import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { LinkOpenIntent } from '../../links/placement/link-open-intent'
import type { BrowserOpenOutcome } from './browser-link-destination'

export type BrowserLinkOpenContext = {
  linkIntent: LinkOpenIntent | null
  isCurrentRequest?: () => boolean
  canReveal?: () => boolean
  onBeforeReveal?: () => void
  /** An explicit browser choice presents the tab even when ordinary links open in background. */
  foreground?: boolean
  /** Setup pages may reopen an existing tab with the same URL and browser profile. */
  reuseWebsite?: boolean
  /** Wait for the initial remote navigation while the caller still owns the open. */
  initialNavigationSignal?: AbortSignal
  /** Host qualified at click; used when the intent names none. */
  clickHostId?: ExecutionHostId | null
  /** Chooser actions refuse when no qualified click host exists. */
  requireClickHost?: boolean
  /** Detailed outcome, delivered once before the opener projects it into a toast, error or page id. */
  onDetailedOutcome?: (outcome: BrowserOpenOutcome) => void
}
