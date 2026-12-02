import { describe, expect, it, vi } from 'vitest'
import { TerminalHostCapError } from '../../../../shared/terminal/pty/lifecycle/terminal-host-cap-refusal'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import { readCreateWarningItems } from '../../../../shared/worktree/creation/create-warning-details-schema'
import type { RuntimeLocalWorktreeTerminalPorts } from '../startup/runtime-local-worktree-terminal-startup'
import { createRuntimeFolderWorktree } from './runtime-folder-worktree-create'

vi.mock('./runtime-local-worktree-setup', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  prepareRuntimeLocalWorktreeSetup: async () => {
    throw new Error('Could not read /work/folder/orca.yaml or /home/u/.orca/hooks')
  }
}))

function createFolder(
  createTerminal: RuntimeLocalWorktreeTerminalPorts['createTerminal'],
  request: { activate?: boolean; onStartupTerminalCreated?: () => void } = {},
  steps: Pick<
    Parameters<typeof createRuntimeFolderWorktree>[0],
    'draftPaste' | 'startupFollowup'
  > = {}
) {
  const terminals = {
    canSpawn: true,
    createTerminal: vi.fn(createTerminal),
    pasteDraft: vi.fn(),
    sendFollowup: vi.fn(),
    provision: vi.fn(async () => ({ setupSpawned: false, setupTerminalHandle: null })),
    activate: vi.fn()
  }
  const activate = vi.fn()
  const created = createRuntimeFolderWorktree({
    request: { repoSelector: 'id:folder1', name: 'feature', wslUserAct: true, ...request },
    repo: {
      id: 'folder1',
      path: '/work/folder',
      displayName: 'Folder',
      badgeColor: '#888888',
      addedAt: 0,
      kind: 'folder'
    },
    startup: { command: 'claude' },
    createdWithAgent: 'claude',
    ...steps,
    deps: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a folder create reads only these store members.
      store: {
        getSettings: () => ({ workspaceDir: '/work', nestWorkspaces: false }),
        setWorktreeMeta: (_target: unknown, meta: unknown) => meta
      } as never,
      terminals,
      invalidateResolvedWorktrees: () => {},
      notifyWorktreesChanged: () => {},
      emitCreated: () => {},
      activate,
      setup: { runtimeTarget: () => undefined, shouldUseSetupRunner: true }
    }
  })
  return { created, terminals, activate }
}

describe('createRuntimeFolderWorktree', () => {
  it('appends a failed startup after the setup note instead of replacing it', async () => {
    const { created } = createFolder(async () => {
      throw new TerminalHostCapError(256, 256)
    })
    const result = await created

    // The legacy text keeps its bytes; the typed note leaves the host's paths out.
    expect(result.warning).toBe(
      'Setup did not run for this folder workspace: Could not read /work/folder/orca.yaml or /home/u/.orca/hooks Also failed to create the startup terminal for /work/folder: The host is already running as many terminals as Orca allows. Close a terminal you no longer need, then try again. (256 of 256 terminals in use)'
    )
    expect(readCreateWarningItems(result)).toEqual([
      {
        kind: 'note',
        text: 'Setup did not run for this folder workspace: Could not read folder/orca.yaml or …'
      },
      expect.objectContaining({ kind: 'terminal_start_failed', detail: '' })
    ])
  })

  it('never reports or retries a started terminal because a later callback threw', async () => {
    const started: RuntimeTerminalCreate = { handle: 'term_1', worktreeId: 'w', title: null }
    const { created, terminals, activate } = createFolder(async () => started, {
      activate: true,
      onStartupTerminalCreated: () => {
        throw new Error('listener failed')
      }
    })
    const result = await created

    expect(result.startupTerminal).toMatchObject({ spawned: true, handle: 'term_1' })
    expect(readCreateWarningItems(result)?.map((item) => item.kind)).toEqual(['note'])
    expect(terminals.createTerminal).toHaveBeenCalledTimes(1)
    // The window would otherwise start the same agent again.
    expect(activate).toHaveBeenCalledWith('folder1', expect.any(String), undefined, undefined)
  })

  it('runs the draft paste and follow-up even after the created callback threw', async () => {
    const started: RuntimeTerminalCreate = { handle: 'term_2', worktreeId: 'w', title: null }
    const { created, terminals, activate } = createFolder(
      async () => started,
      {
        onStartupTerminalCreated: () => {
          throw new Error('listener failed')
        }
      },
      {
        draftPaste: { agent: 'claude', content: 'draft' },
        startupFollowup: { agent: 'claude', prompt: 'next' }
      }
    )
    terminals.pasteDraft.mockImplementation(() => {
      throw new Error('paste failed')
    })
    const result = await created

    expect(terminals.pasteDraft).toHaveBeenCalledWith('term_2', {
      agent: 'claude',
      content: 'draft'
    })
    expect(terminals.sendFollowup).toHaveBeenCalledWith(
      'term_2',
      { agent: 'claude', prompt: 'next' },
      started
    )
    expect(result.startupTerminal).toMatchObject({ spawned: true, handle: 'term_2' })
    // Only the setup note: the started terminal is never reported, and nothing is activated.
    expect(readCreateWarningItems(result)?.map((item) => item.kind)).toEqual(['note'])
    expect(activate).not.toHaveBeenCalled()
  })
})
