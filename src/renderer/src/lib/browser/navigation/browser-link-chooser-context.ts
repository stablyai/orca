import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BrowserOpenOutcome } from './browser-link-destination'

/** What a link chooser action carries through the browser opener. */
export type BrowserLinkChooserContext = {
  /** Host qualified at click; used when the intent names none. */
  clickHostId?: ExecutionHostId | null
  /** Chooser actions refuse when no qualified click host exists. */
  requireClickHost?: boolean
  /** Detailed outcome, delivered once before the opener projects it into a toast, error or page id. */
  onDetailedOutcome?: (outcome: BrowserOpenOutcome) => void
}
