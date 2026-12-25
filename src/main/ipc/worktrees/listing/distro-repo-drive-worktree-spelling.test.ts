// Listings spell a drive worktree of a repo inside a distro `C:\…` (translateWslOutputPath), so the
// startup re-key must leave its saved state there, and bring back what earlier versions moved to `C:/…`.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import {
  tabGroup,
  terminalTab,
  unifiedTab
} from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { hashWorktreeId } from '../../../pty/history/terminal-history-id'
import { rekeyWindowsSeparatorWorktreesAtStartup } from '../../../workspaces/catalog/windows-separator-startup'

const listedId = 'app::C:\\trees\\wt'
const slashedId = 'app::C:/trees/wt'

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-distro-spelling-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

async function restarted(session: Partial<WorkspaceSessionState>, historyRoots: string[] = []) {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'app', path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app' }))
  written.setWorkspaceSession({ ...getDefaultWorkspaceSession(), ...session })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  const store = createStore()
  await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => historyRoots)
  return store.getWorkspaceSession()
}

const layoutOf = (leafId: string) => ({
  root: { type: 'leaf' as const, leafId },
  activeLeafId: leafId,
  expandedLeafId: null
})
const terminal = (id: string, tabId: string) => terminalTab(tabId, id, null, `pty-${tabId}`)
const chat = (id: string, tabId: string): Tab => ({
  ...unifiedTab(tabId, id, 'g1'),
  contentType: 'agent-session',
  entityId: tabId
})
const file = (id: string, name: string, dirtyDraftContent: string) => ({
  filePath: `C:\\trees\\wt\\${name}`,
  relativePath: name,
  worktreeId: id,
  language: 'typescript',
  dirtyDraftContent
})

it.each([
  ['kept', listedId],
  ['brought back', slashedId]
])('keeps the tabs and the selected workspace under the listed id: %s', async (_name, savedId) => {
  const session = await restarted({
    activeWorktreeId: savedId,
    activeWorkspaceKey: `worktree:${savedId}`,
    tabsByWorktree: { [savedId]: [terminal(savedId, 't1')] }
  })

  expect(session.tabsByWorktree).toMatchObject({ [listedId]: [{ id: 't1' }] })
  expect(session.tabsByWorktree).not.toHaveProperty([slashedId])
  expect(session.activeWorktreeId).toBe(listedId)
  expect(session.activeWorkspaceKey).toBe(`worktree:${listedId}`)
})

it('merges tabs, chats, edits and layout saved under both, dropping neither side', async () => {
  const side = (id: string, name: string) => ({
    tabs: [terminal(id, `tab-${name}`)],
    unified: [unifiedTab(`tab-${name}`, id, 'g1'), chat(id, `${name}-chat`)],
    // One group id on both sides: its strip has to list the tabs of both.
    groups: [tabGroup('g1', id, [`tab-${name}`, `${name}-chat`])]
  })
  const listed = side(listedId, 'listed')
  const slashed = side(slashedId, 'slashed')
  const session = await restarted({
    tabsByWorktree: { [slashedId]: slashed.tabs, [listedId]: listed.tabs },
    unifiedTabs: { [slashedId]: slashed.unified, [listedId]: listed.unified },
    tabGroups: { [slashedId]: slashed.groups, [listedId]: listed.groups },
    terminalLayoutsByTabId: {
      'tab-listed': layoutOf('11111111-1111-4000-8000-000000000001'),
      'tab-slashed': layoutOf('11111111-1111-4000-8000-000000000002')
    },
    tabGroupLayouts: {
      [slashedId]: { type: 'leaf', groupId: 'g1' },
      [listedId]: { type: 'leaf', groupId: 'g1' }
    },
    openFilesByWorktree: {
      [slashedId]: [file(slashedId, 'b.ts', 'slashed edit')],
      [listedId]: [file(listedId, 'a.ts', 'listed edit')]
    }
  })

  expect(Object.keys(session.tabsByWorktree)).toEqual([listedId])
  expect(session.tabGroups?.[listedId].map((group) => group.tabOrder)).toEqual([
    ['tab-listed', 'listed-chat', 'tab-slashed', 'slashed-chat']
  ])
  expect(session.unifiedTabs?.[listedId]).toHaveLength(4)
  expect(session.openFilesByWorktree?.[listedId].map((row) => row.dirtyDraftContent)).toEqual([
    'listed edit',
    'slashed edit'
  ])
})

it('keeps both unsaved edits of one file through the merge and another restart', async () => {
  const merged = await restarted({
    openFilesByWorktree: {
      [slashedId]: [file(slashedId, 'a.ts', 'slashed edit')],
      [listedId]: [file(listedId, 'a.ts', 'listed edit')]
    },
    tabsByWorktree: {
      [slashedId]: [terminal(slashedId, 't1')],
      [listedId]: [terminal(listedId, 't2')]
    }
  })
  await closeTestStores()
  const session = await restarted(merged)

  expect(session.tabsByWorktree).toMatchObject({ [listedId]: [{ id: 't2' }, { id: 't1' }] })
  expect(Object.keys(session.openFilesByWorktree ?? {})).toEqual([listedId])
  // The window opens stranded text as a recovered tab.
  expect(session.openFilesByWorktree?.[listedId]).toMatchObject([
    {
      dirtyDraftContent: 'listed edit',
      strandedDrafts: [{ dirtyDraftContent: 'slashed edit' }]
    }
  ])
})

it('puts back the shell history an earlier version renamed, before any newer lines', async () => {
  const root = join(testState.dir, 'terminal-history')
  const historyOf = (id: string) => join(root, hashWorktreeId(id), 'bash_history')
  const write = (id: string, lines: string) => {
    mkdirSync(join(root, hashWorktreeId(id)), { recursive: true })
    writeFileSync(historyOf(id), lines)
  }
  const tabs = { tabsByWorktree: { [listedId]: [terminal(listedId, 't1')] } }

  write(slashedId, 'older')
  await restarted(tabs, [root])
  expect(readFileSync(historyOf(listedId), 'utf8')).toBe('older')
  await closeTestStores()

  write(slashedId, 'late\n')
  await restarted(tabs, [root])
  expect(readFileSync(historyOf(listedId), 'utf8')).toBe('late\nolder')
  expect(existsSync(historyOf(slashedId))).toBe(false)
})

it('finds earlier distro history under a newly re-keyed editor-only checkout', async () => {
  const mixed = 'app::C:/trees\\wt'
  const root = join(testState.dir, 'history')
  const old = join(root, hashWorktreeId(slashedId))
  mkdirSync(old, { recursive: true })
  writeFileSync(join(old, 'bash_history'), 'saved')
  const session = await restarted(
    { openFilesByWorktree: { [mixed]: [file(mixed, 'a.ts', 'edit')] } },
    [root]
  )
  expect(session.openFilesByWorktree?.[listedId]).toMatchObject([{ dirtyDraftContent: 'edit' }])
  expect(readFileSync(join(root, hashWorktreeId(listedId), 'bash_history'), 'utf8')).toBe('saved')
})
