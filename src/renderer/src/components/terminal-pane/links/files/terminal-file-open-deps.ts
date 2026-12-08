import type { HttpLinkDestination } from '@/lib/browser/navigation/http-link-destinations'
import type { FileLinkOpenPlacement } from '../../../../../../shared/file-links/file-link-open-placement'
import type { ExplicitFileOpenDestination, FileOpenFailure } from './terminal-file-open-failure'

/** How openDetectedFilePath opens one detected path: its owner, gesture and destination. */
export type TerminalFileOpenDeps = {
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId?: string | null
  wslDistro?: string | null
  /** Shift+modifier: the OS default app, or the other link-routing browser for a local HTML file. */
  openWithSystemDefault?: boolean
  /** Routes like openWithSystemDefault, but only saves a copy of the file or folder; never opens it. */
  downloadOnly?: boolean
  /** Where a local HTML file opens, chosen from its popover; otherwise link routing decides. */
  browserDestination?: HttpLinkDestination
  /** The paired-server terminal that printed the link; lets its host grant a file outside workspaces. */
  terminalHandle?: string | null
  hostFileOnly?: boolean
  /** Reports a path that could not be verified before opening; skipped once a later open supersedes it. */
  onOpenFailure?: (failure: FileOpenFailure) => void
  /** The tab that owns the link; editor opens place themselves relative to its group. */
  sourceTabId?: string | null
  /** "Open in new tab": pins the source tab's group at activation, or refuses. */
  openInSourceGroup?: boolean
  /** Opt-in menu request; the legacy flag remains editor-only. */
  openInSourceGroupSurface?: 'internal' | 'browser'
  /** Explicit per-click placement override (e.g. "Open to the side"); wins over global placement. */
  placement?: FileLinkOpenPlacement
  /** An explicit open button's destination: skips link routing and never falls back silently. */
  explicitDestination?: ExplicitFileOpenDestination
  /** An explicit 'orca-browser' open that showed no page (refused, unsupported, failed or unroutable). */
  onBrowserOpenFailure?: () => void
}
