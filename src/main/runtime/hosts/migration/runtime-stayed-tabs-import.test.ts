import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  openTopologyStore,
  reopenTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

const LEAF = '11111111-1111-4111-8111-111111111111'
let dir = ''

afterEach(async () => {
  await closeTrackedTopologyStores()
  rmSync(dir, { recursive: true, force: true })
})

it('shows arriving tabs to connected windows at once, starts no shell, and keeps the receipt', async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-stayed-tabs-'))
  const worktreeId = `app::${dir}`
  const store = await openTopologyStore(
    dir,
    JSON.stringify({
      ...JSON.parse(emptyTerminalSessionProfile()),
      repos: [
        { id: 'app', path: dir, displayName: 'app', badgeColor: 'blue', addedAt: 1, kind: 'folder' }
      ],
      orcadMigrationEvictedReceipts: [
        {
          migrationId: 'm1',
          manifestSha256: 'a'.repeat(64),
          importedAt: '2026-12-01T00:00:00.000Z'
        }
      ]
    })
  )
  const runtime = new OrcaRuntimeService(store)
  const spawn = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a start would call the controller here.
  runtime.parts.ptyHost.setPtyController({ spawn, hasPty: () => false } as unknown as Parameters<
    typeof runtime.parts.ptyHost.setPtyController
  >[0])
  expect((await runtime.parts.tabs.listMobileSessionTabs(`id:${worktreeId}`)).tabs).toEqual([])
  const frames: RuntimeMobileSessionTabsResult[] = []
  runtime.parts.tabs.onMobileSessionTabsChanged((frame) => frames.push(frame))

  const row = { groupId: 'g1', worktreeId, customLabel: null, color: null, createdAt: 0 }
  const filePath = join(dir, 'a.txt')
  const request = {
    migrationId: 'm1',
    worktreeId,
    session: {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        [worktreeId]: [
          {
            id: 'shell',
            ptyId: null,
            worktreeId,
            title: 'Terminal 1',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 0
          }
        ]
      },
      terminalLayoutsByTabId: {
        shell: {
          root: { type: 'leaf' as const, leafId: LEAF },
          activeLeafId: LEAF,
          expandedLeafId: null
        }
      },
      openFilesByWorktree: {
        [worktreeId]: [{ filePath, relativePath: 'a.txt', worktreeId, language: 'plaintext' }]
      },
      unifiedTabs: {
        [worktreeId]: [
          {
            ...row,
            id: 'shell',
            entityId: 'shell',
            contentType: 'terminal' as const,
            label: 'Terminal 1',
            sortOrder: 0
          },
          {
            ...row,
            id: filePath,
            entityId: filePath,
            contentType: 'editor' as const,
            label: 'a.txt',
            sortOrder: 1
          }
        ]
      },
      tabGroups: {
        [worktreeId]: [
          { id: 'g1', worktreeId, activeTabId: 'shell', tabOrder: ['shell', filePath] }
        ]
      },
      tabGroupLayouts: { [worktreeId]: { type: 'leaf' as const, groupId: 'g1' } }
    }
  }
  await expect(
    runtime.parts.hostMoves.orcadMigration.importStayedTabs({
      ...request,
      worktreeId: 'app::/not/listed'
    })
  ).rejects.toThrow()
  const flush = vi.spyOn(store, 'flushPendingOrThrowAsync')
  await expect(runtime.parts.hostMoves.orcadMigration.importStayedTabs(request)).resolves.toEqual({
    state: 'imported',
    notTaken: []
  })
  // After a lost answer, or a flush that failed.
  await expect(runtime.parts.hostMoves.orcadMigration.importStayedTabs(request)).resolves.toEqual({
    state: 'already-imported',
    notTaken: []
  })
  expect(flush).toHaveBeenCalledTimes(2)
  await vi.waitFor(() =>
    expect(frames.at(-1)?.tabs.map(({ type }) => type)).toEqual(['terminal', 'file'])
  )
  expect(spawn).not.toHaveBeenCalled()

  const restarted = await reopenTopologyStore(store, dir)
  expect(restarted.parts.orcadStayedTabs.importStayedTabs(request)).toEqual({
    state: 'already-imported',
    notTaken: []
  })
  expect(restarted.getWorkspaceSession().unifiedTabs?.[worktreeId]).toHaveLength(2)
})
