import { describe, expect, it, vi } from 'vitest'
import { TerminalHostCapError } from '../../../../shared/terminal/pty/lifecycle/terminal-host-cap-refusal'
import { readCreateWarningItems } from '../../../../shared/worktree/creation/create-warning-details-schema'
import { prepareGroupFolderCreation } from './runtime-group-folder-setup'

vi.mock('./runtime-local-worktree-setup', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  prepareRuntimeLocalWorktreeSetup: async () => {
    throw new Error('hooks unreadable')
  }
}))

describe('prepareGroupFolderCreation', () => {
  it('keeps the setup note when the startup terminal then fails', async () => {
    const result = await prepareGroupFolderCreation({
      input: { projectGroupId: 'g1', startupCommand: 'npm run dev' },
      group: {
        id: 'g1',
        name: 'Group',
        parentPath: '/work/group',
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 0,
        updatedAt: 0
      },
      workspace: {
        id: 'ws1',
        projectGroupId: 'g1',
        name: 'feature',
        folderPath: '/work/group/feature',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        createdAt: 0,
        updatedAt: 0
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this create reads only disabledTuiAgents.
      settings: { disabledTuiAgents: [] } as never,
      ports: {
        canSpawn: true,
        createTerminal: async () => {
          throw new TerminalHostCapError(256, 256)
        },
        pasteDraft: () => {},
        sendFollowup: () => {},
        provision: async () => ({ setupSpawned: false, setupTerminalHandle: null }),
        activate: () => {}
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a plain startup command needs no builder.
      startupBuilders: {} as never,
      wait: async () => ({ exitCode: 0 })
    })

    expect(result.warning).toMatch(
      /^Setup did not run\. Check the group’s workspace hooks and try Setup again\. Also failed to create the startup terminal for /
    )
    expect(
      readCreateWarningItems(result)
        ?.slice(0, 2)
        .map((item) => item.kind)
    ).toEqual(['note', 'terminal_start_failed'])
  })
})
