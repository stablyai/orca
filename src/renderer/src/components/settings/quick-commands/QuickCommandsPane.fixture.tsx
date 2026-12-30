import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { QuickCommandsPane } from './QuickCommandsPane'

const REPO = {
  id: 'repo-fixture',
  path: '/tmp/repo-fixture',
  displayName: 'orca-fixture',
  badgeColor: '#3b82f6',
  addedAt: 0,
  kind: 'git' as const
}

const BOT_HOME: FolderWorkspace = {
  id: 'fw-release-helper',
  projectGroupId: 'bots',
  name: 'Release helper',
  folderPath: '/tmp/release-helper',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
}
const BOT_SCOPE_KEY = folderWorkspaceKey(BOT_HOME.id)

const COMMANDS: TerminalQuickCommand[] = [
  {
    id: 'cmd-studio',
    label: 'Open Studio',
    command: 'pnpm studio',
    appendEnter: true,
    scope: { type: 'repo', repoId: BOT_SCOPE_KEY }
  },
  {
    id: 'cmd-dev',
    label: 'Start dev server',
    command: 'pnpm dev',
    appendEnter: true,
    scope: { type: 'repo', repoId: REPO.id }
  },
  {
    id: 'cmd-status',
    label: 'Git status',
    command: 'git status',
    appendEnter: true,
    scope: { type: 'global' }
  }
]

const SETTINGS = { ...getDefaultSettings('/tmp'), terminalQuickCommands: COMMANDS }

const store = {
  repos: [REPO],
  // Another computer's copy of the same id comes first, so an unqualified lookup shows its name.
  folderWorkspaces: [
    { ...BOT_HOME, name: 'Copy on another computer', executionHostId: 'runtime:server' as const },
    BOT_HOME
  ],
  settings: SETTINGS
}

function Pane(): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <div className="min-h-72 bg-background p-4">
        <QuickCommandsPane settings={SETTINGS} />
      </div>
    </ConfirmationDialogProvider>
  )
}

async function click(find: () => HTMLElement | null | undefined): Promise<void> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const element = find()
    if (element) {
      element.click()
      await new Promise((resolve) => setTimeout(resolve, 80))
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new Error('Scope filter control did not appear')
}

export const botCommand = defineFixture({ width: 720, store, render: () => <Pane /> })

export const filteredToBot = defineFixture({
  width: 720,
  store,
  render: () => <Pane />,
  interact: async (frame) => {
    const body = frame.ownerDocument.body
    const option = (value: string) =>
      body.querySelector<HTMLElement>(`[cmdk-item][data-value="${value}"]`)
    await click(() => frame.querySelector<HTMLElement>('[role="combobox"]'))
    await click(() => option('__global__'))
    await click(() => option(REPO.id))
  }
})
