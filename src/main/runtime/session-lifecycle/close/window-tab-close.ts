import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  TerminalCloseMatch,
  TerminalTabCloseOptions
} from '#shared/workspace-layout/terminal-surfaces/terminal-tab-close'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import type { TerminalStop } from './closed-tab-terminal'
import type { MobileSessionTabCloseOptions } from './mobile-session-tab-close-outcome'
import type { SavedTerminalClose } from './saved-terminal-close'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'

type AnsweringNotifier = RuntimeNotifier & Required<Pick<RuntimeNotifier, 'closeTerminalTab'>>

/** Whether the window says when it closed a tab; some notifiers only pass the close on. */
export function answersTabCloses(notifier: RuntimeNotifier | null): notifier is AnsweringNotifier {
  return Boolean(notifier?.closeTerminalTab)
}

/** One close handed to the window that shows the tab. */
export type WindowTabClosing = {
  /** Settles after the renderer's pin guard, retirement and forced session flush. */
  ask(): Promise<void>
  /** Lets a hidden window stop publishing again. */
  release(): void
  /** False once another tab or terminal took the id the close was asked for. */
  isSameTab(): boolean
  isStillSaved(): boolean
  /** A row main runs itself and still lists: relay recovery may acknowledge a tab the window never had. */
  findLeftover(): {
    snapshot: RuntimeMobileSessionTabsSnapshot
    row: RuntimeMobileSessionTerminalTab
  } | null
}

/** Has the window that shows a terminal tab close it, and reads what that left behind. */
export class WindowTabClose {
  constructor(
    private readonly deps: Pick<SessionTabClosingDeps, 'window' | 'sessions' | 'tabs'>,
    private readonly saved: SavedTerminalClose
  ) {}

  begin(
    notifier: AnsweringNotifier,
    {
      worktreeId,
      tab: { parentTabId },
      options
    }: {
      worktreeId: string
      tab: RuntimeMobileSessionTerminalTab
      options: MobileSessionTabCloseOptions
    },
    stop?: TerminalStop
  ): WindowTabClosing {
    // Commit the acknowledged identity even if renderer flush rebased its omission.
    const acknowledged = this.saved.captureTabRetirement(worktreeId, parentTabId)
    const relay = relayOptions(options, stop?.terminal)
    return {
      release: this.holdWindow(options),
      ask: () => notifier.closeTerminalTab(parentTabId, worktreeId, ...relay),
      isSameTab: () => (!stop || stop.canStop()) && acknowledged(stop?.terminal).matches,
      isStillSaved: () => acknowledged().hasPersistedTab,
      findLeftover: () => this.findLeftover(worktreeId, parentTabId)
    }
  }

  private holdWindow({ clientNavigationId }: MobileSessionTabCloseOptions): () => void {
    const windowId = this.deps.window.graphAuthority.liveWindowId()
    const desktop = getRuntimeDesktopSurface()
    if (windowId !== null && !desktop.hasLiveRenderer(windowId)) {
      throw new Error('runtime_unavailable')
    }
    const release =
      clientNavigationId && windowId !== null
        ? desktop.holdRendererPublication?.(windowId)
        : undefined
    return release ?? (() => {})
  }

  private findLeftover(
    worktreeId: string,
    parentTabId: string
  ): ReturnType<WindowTabClosing['findLeftover']> {
    const { sessions, tabs } = this.deps
    const snapshot = tabs.mobileSessionTabsByWorktree.get(worktreeId)
    const row = snapshot?.tabs.find(
      (candidate): candidate is RuntimeMobileSessionTerminalTab =>
        candidate.type === 'terminal' && candidate.parentTabId === parentTabId
    )
    return snapshot &&
      row &&
      sessions.sessionPtyOwnership.isRuntimeOwnedHeadlessTab(worktreeId, row)
      ? { snapshot, row }
      : null
  }
}

/** A plain close passes no options at all. */
function relayOptions(
  { localPtyTeardownOwnedExternally, force }: MobileSessionTabCloseOptions,
  expectedTerminal?: TerminalCloseMatch
): [TerminalTabCloseOptions?] {
  const skipStop = localPtyTeardownOwnedExternally || expectedTerminal?.ptyId === null
  return skipStop || force || expectedTerminal
    ? [
        {
          ...(skipStop ? { localPtyTeardownOwnedExternally: true } : {}),
          ...(force ? { force: true } : {}),
          ...(expectedTerminal ? { expectedTerminal } : {})
        }
      ]
    : []
}
