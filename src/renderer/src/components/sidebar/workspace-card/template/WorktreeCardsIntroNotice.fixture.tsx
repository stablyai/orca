import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { WorktreeCardsIntroNotice } from './WorktreeCardsIntroNotice'
import SidebarWorkspaceOptionsMenu from '../../worktree-list/controls/SidebarWorkspaceOptionsMenu'

const settings = {
  ...getDefaultSettings('/home/fixture'),
  experimentalNewWorktreeCardStyle: false,
  experimentalWorktreeCardV2: false,
  worktreeCardStyleInSettings: true
}

const v1Settings = {
  ...getDefaultSettings('/home/fixture'),
  experimentalNewWorktreeCardStyle: true,
  experimentalWorktreeCardV2: false,
  worktreeCardStyleInSettings: true
}

const newUserSettings = {
  ...getDefaultSettings('/home/fixture'),
  experimentalNewWorktreeCardStyle: true,
  experimentalWorktreeCardV2: true,
  worktreeCardStyleInSettings: false
}

const folderRepo = {
  id: 'repo-folder',
  path: '/Users/fixture/Documents/design-notes',
  displayName: 'design-notes',
  kind: 'folder' as const,
  badgeColor: '#3b82f6',
  worktreeBaseDir: '/Users/fixture/Documents/design-notes',
  addedAt: 0
}

// The note floats right of a sidebar strip, over the main area.
const render = (): React.JSX.Element => (
  <div className="flex h-[380px]">
    <div className="flex w-[240px] flex-col bg-worktree-sidebar py-2">
      <WorktreeCardsIntroNotice />
      <div className="mx-2 rounded-lg px-2.5 py-2 text-sm text-worktree-sidebar-foreground">
        release-train
      </div>
    </div>
  </div>
)

// The note opens on Minimal (v2), so the list beside it is already a preview.
export const previewing = defineFixture({
  width: 660,
  store: { settings, worktreeCardsIntroNoticeSeen: true, worktreeCardsIntroChoice: 'v2' },
  render
})

export const flippedToClassic = defineFixture({
  width: 660,
  store: { settings, worktreeCardsIntroNoticeSeen: true, worktreeCardsIntroChoice: 'classic' },
  render
})

// PR focused (v1) users are invited to preview Minimal (v2) live.
export const v1PreviewingV2 = defineFixture({
  width: 660,
  store: {
    settings: v1Settings,
    worktreeCardsIntroNoticeSeen: true,
    worktreeCardsV2IntroNoticeSeen: true,
    worktreeCardsIntroChoice: 'v2'
  },
  render
})

export const v1FlippedToV1 = defineFixture({
  width: 660,
  store: {
    settings: v1Settings,
    worktreeCardsIntroNoticeSeen: true,
    worktreeCardsV2IntroNoticeSeen: true,
    worktreeCardsIntroChoice: 'v1'
  },
  render
})

// New user (Minimal only, no card style switcher): shown after first agent run.
export const newUserGit = defineFixture({
  width: 660,
  store: {
    settings: newUserSettings,
    worktreeCardsIntroNoticeSeen: true,
    worktreeCardsV2IntroNoticeSeen: true,
    worktreeCardsMinimalDisplayIntroSeen: true,
    worktreeCardsMinimalDisplayIntroOpen: true
  },
  render
})

// New user with only a plain folder workspace: hides git/PR toggles and adapts copy.
export const newUserFolder = defineFixture({
  width: 660,
  store: {
    settings: newUserSettings,
    repos: [folderRepo],
    worktreeCardsIntroNoticeSeen: true,
    worktreeCardsV2IntroNoticeSeen: true,
    worktreeCardsMinimalDisplayIntroSeen: true,
    worktreeCardsMinimalDisplayIntroOpen: true
  },
  render
})

// Too little room beside the sidebar: the note drops under the first row instead of clipping.
export const narrow = defineFixture({
  width: 420,
  store: { settings, worktreeCardsIntroNoticeSeen: true, worktreeCardsIntroChoice: 'v2' },
  render
})

// After Keep: the pointer under Workspace options (existing user with Card style + Card display).
export const keptHint = defineFixture({
  width: 280,
  store: {
    settings: {
      ...settings,
      experimentalNewWorktreeCardStyle: true,
      experimentalWorktreeCardV2: true
    },
    worktreeCardsIntroKeptHintOpen: true
  },
  render: () => (
    <div className="flex h-28 items-start justify-end bg-worktree-sidebar p-2">
      <SidebarWorkspaceOptionsMenu />
    </div>
  )
})

// After Got it: the pointer under Workspace options (new user — Card display only).
export const keptHintNewUser = defineFixture({
  width: 280,
  store: {
    settings: newUserSettings,
    worktreeCardsIntroKeptHintOpen: true
  },
  render: () => (
    <div className="flex h-28 items-start justify-end bg-worktree-sidebar p-2">
      <SidebarWorkspaceOptionsMenu />
    </div>
  )
})
