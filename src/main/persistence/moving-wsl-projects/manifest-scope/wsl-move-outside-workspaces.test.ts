// The host lists `C:\trees\app-wt` as `/mnt/c/trees/app-wt`, so tabs moved under the Windows path
// never show there. The plan leaves such a project here, with the folders that keep it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { planWslMove } from './wsl-move-delta-plan'
import type { WslMoveSessionTabs } from './wsl-move-outside-workspaces'

const ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\me'
const APP_OUTSIDE = 'app::C:\\trees\\app-wt'

const repo = (id: string): Repo => ({
  id,
  path: `${ROOT}\\${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0
})

const terminal = (worktreeId: string): TerminalTab => ({
  id: 'terminal',
  ptyId: null,
  worktreeId,
  title: 'Terminal',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
})

const chat = (worktreeId: string): Tab => ({
  id: 'chat',
  entityId: 'chat',
  groupId: 'group',
  worktreeId,
  contentType: 'agent-session',
  label: 'Chat',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
})

let userDataPath: string
beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-outside-workspaces-'))
})
afterEach(() => {
  rmSync(userDataPath, { recursive: true, force: true })
})

const plan = (workspaceSession: WslMoveSessionTabs) =>
  planWslMove(
    userDataPath,
    {
      repos: [repo('app'), repo('site')],
      folderWorkspaces: [],
      projectGroups: [],
      workspaceSession
    },
    'Ubuntu',
    { repoIds: [], folderWorkspaceIds: [], highestGeneration: 0, repos: [] }
  )

it('leaves here only the project with a terminal open outside the distro', () => {
  const inside = `site::${ROOT}\\site-wt`
  expect(
    plan({
      tabsByWorktree: { [APP_OUTSIDE]: [terminal(APP_OUTSIDE)], [inside]: [terminal(inside)] }
    })
  ).toMatchObject({
    outcome: 'ready',
    plan: {
      repoIds: ['site'],
      refused: [
        {
          kind: 'repo',
          id: 'app',
          reason: 'outside-workspace-tabs',
          outsideWorkspaces: ['C:\\trees\\app-wt']
        }
      ]
    }
  })
})

it('moves it once only a chat is open there, which stays on this computer anyway', () => {
  expect(
    plan({
      tabsByWorktree: { [APP_OUTSIDE]: [] },
      unifiedTabs: { [APP_OUTSIDE]: [chat(APP_OUTSIDE)] }
    })
  ).toMatchObject({ outcome: 'ready', plan: { repoIds: ['app', 'site'], refused: [] } })
})
