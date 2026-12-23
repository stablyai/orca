import { expect, it } from 'vitest'
import type { PtyListedSession } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { canEndResourcePty } from '../pty/use-resource-pty-actions'
import type { ResourcePtyRow } from '../pty/resource-pty-view-model'
import { mergeSnapshotAndSessions } from './merge-snapshot-and-sessions'

const listed = (id: string, heldByOtherWindow?: true): PtyListedSession => ({
  id,
  cwd: '/',
  title: '',
  worktreeId: 'repo::/w',
  incarnationId: 'inc',
  fencedTermination: true,
  agentOwnership: 'absent',
  ...(heldByOtherWindow ? { heldByOtherWindow } : {})
})

it('marks another window’s PTYs read-only and non-endable', () => {
  const ctx = {
    tabsByWorktree: {},
    ptyIdsByTabId: {},
    workspaceSessionReady: true,
    repoDisplayNameById: new Map([['repo', 'Repo']]),
    repoConnectionIdById: new Map(),
    repoRuntimeHostIdById: new Map()
  }
  const rows = mergeSnapshotAndSessions(null, [listed('other', true), listed('local')], ctx)
    .flatMap((group) => group.worktrees)
    .flatMap((worktree) => worktree.sessions)
  expect(rows.map((row) => [row.sessionId, row.readOnly ?? false])).toEqual([
    ['other', true],
    ['local', false]
  ])

  const ptyRow = (session: PtyListedSession): ResourcePtyRow => ({
    session,
    identity: session.id,
    label: session.title,
    usesRuntimeTitle: false,
    sortName: session.title,
    lastActivityAt: 0,
    workspace: null,
    project: null,
    workspaceId: null,
    workspacePath: null,
    tabId: null,
    paneKey: null,
    binding: 'unbound'
  })
  expect(canEndResourcePty(ptyRow(listed('local')))).toBe(true)
  expect(canEndResourcePty(ptyRow(listed('other', true)))).toBe(false)
})
