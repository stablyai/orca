import { defineFixture } from '../../../component-fixtures/component-fixture'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import SidebarToolbar from './SidebarToolbar'

const HINT_SEEN_KEY = 'orca.workspaceBoardMovedHintSeen.v1'
const ELIGIBLE_STORE = {
  persistedUIReady: true,
  featureInteractions: { 'workspace-board': { firstInteractedAt: 1, interactionCount: 1 } },
  workspaceBoardUsedBeforeLaunch: true
}

function SidebarFooter({
  width,
  inset = 24,
  workspaceBoardAvailable = true
}: {
  width: number
  inset?: number
  workspaceBoardAvailable?: boolean
}): React.JSX.Element {
  // Mirrors the sidebar shell: clipped column with the toolbar pinned to the bottom.
  return (
    <TooltipProvider>
      <div className="flex h-[120px] items-end" style={{ paddingLeft: inset }}>
        <div
          data-sidebar-content-shell=""
          className="relative flex h-full flex-col overflow-hidden bg-worktree-sidebar"
          style={{ width }}
        >
          <div className="relative mt-auto shrink-0">
            <SidebarToolbar
              workspaceBoardAvailable={workspaceBoardAvailable}
              workspaceBoardOpen={false}
              onWorkspaceBoardToggle={() => {}}
            />
          </div>
        </div>
        <div className="h-full flex-1 bg-background" />
      </div>
    </TooltipProvider>
  )
}

function clearHintSeen(): void {
  window.localStorage.removeItem(HINT_SEEN_KEY)
}

export const movedHint = defineFixture({
  width: 520,
  store: ELIGIBLE_STORE,
  setup: clearHintSeen,
  render: () => <SidebarFooter width={280} />
})

export const movedHintNarrow = defineFixture({
  width: 520,
  store: ELIGIBLE_STORE,
  setup: clearHintSeen,
  render: () => <SidebarFooter width={220} />
})

/** A window narrower than the bubble: it wraps and never crosses the sidebar's left edge. */
export const movedHintNarrowWindow = defineFixture({
  width: 240,
  store: ELIGIBLE_STORE,
  setup: clearHintSeen,
  render: () => <SidebarFooter width={220} inset={20} />
})

function setAppRail(on: boolean): void {
  // Seen, so these show the steady footer rather than the one-time hint.
  window.localStorage.setItem(HINT_SEEN_KEY, 'true')
  useAppStore.setState((state) =>
    state.settings ? { settings: { ...state.settings, experimentalAppRail: on } } : {}
  )
}

/** A new profile without the rail: Settings/Help and Reveal current, no board. */
export const newProfile = defineFixture({
  width: 520,
  setup: () => setAppRail(false),
  render: () => <SidebarFooter width={280} workspaceBoardAvailable={false} />
})

/** An existing profile with the rail: Reveal current lives on the rail, the board stays here. */
export const existingProfileWithRail = defineFixture({
  width: 520,
  setup: () => setAppRail(true),
  render: () => <SidebarFooter width={280} />
})
