// The rail's bottom Settings menu: setup unfinished, its menu open, and a short window.
import React from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { useHelpMenuController, type SetupMilestones } from '../sidebar/chrome/help-menu-controller'
import { AppRailMenu } from './AppRailMenu'
import { AppRail } from './AppRail'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'

const SETUP: SetupMilestones = { done: 3, total: 5 }

function RailShell({
  milestones = null,
  height = 600,
  settingsActive = false
}: {
  milestones?: SetupMilestones | null
  height?: number
  settingsActive?: boolean
}): React.JSX.Element {
  const help = useHelpMenuController(null, 'grouped')
  return (
    <div className="flex" style={{ height }}>
      <div className="flex w-10 shrink-0 flex-col items-center justify-end border-r border-worktree-sidebar-border bg-worktree-sidebar pb-1">
        <AppRailMenu
          help={help}
          milestones={milestones}
          settingsActive={settingsActive}
          onOpenSettings={() => {}}
          tabStop
        />
      </div>
      <div className="flex-1 bg-background" />
      {help.dialog}
    </div>
  )
}

/** Open the menu the way a keyboard user would. */
function openMenu(frame: HTMLElement): Promise<void> {
  const button = frame.querySelector<HTMLElement>('[data-app-rail-item="account"]')
  button?.focus()
  button?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  return new Promise((resolve) => setTimeout(resolve, 300))
}

export const closed = defineFixture({
  width: 300,
  render: () => <RailShell height={120} />
})
export const settingsActive = defineFixture({
  width: 300,
  render: () => <RailShell height={120} settingsActive />
})
export const setup = defineFixture({
  width: 300,
  render: () => <RailShell height={120} milestones={SETUP} />
})
export const open = defineFixture({
  width: 300,
  render: () => <RailShell />,
  interact: openMenu
})
export const setupOpen = defineFixture({
  width: 300,
  render: () => <RailShell milestones={SETUP} />,
  interact: openMenu
})
/** A short window: the menu scrolls within it instead of running off screen. */
export const shortWindowOpen = defineFixture({
  width: 300,
  render: () => <RailShell height={320} />,
  interact: openMenu
})

/** The whole rail. */
function FullRail({ height }: { height: number }): React.JSX.Element {
  return (
    <div className="flex" style={{ height }}>
      {/* The app's left column is a fixed-width flex column; the rail fills its height. */}
      <div className="flex w-10 shrink-0 flex-col">
        <AppRail listVisible />
      </div>
      <div className="flex-1 bg-background" />
    </div>
  )
}
export const railTall = defineFixture({
  width: 300,
  render: () => <FullRail height={420} />
})
export const railShort = defineFixture({
  width: 300,
  render: () => <FullRail height={170} />
})

const SettingsPage = React.lazy(() => import('../settings/Settings'))

/** The rail next to the page area, mounting the real Settings page the way the app shell does. */
function RailWithPage(): React.JSX.Element {
  return (
    <div className="flex" style={{ height: 640 }}>
      <div className="flex w-10 shrink-0 flex-col">
        <AppRail listVisible />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <ConfirmationDialogProvider>
          <React.Suspense fallback={null}>
            <SettingsPage />
          </React.Suspense>
        </ConfirmationDialogProvider>
      </div>
    </div>
  )
}
export const railWithPage = defineFixture({
  width: 900,
  render: () => <RailWithPage />
})
