import { describe, expect, it, vi } from 'vitest'
import { folderWorkspaceToWorktree } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { TerminalHostCapError } from '../../../../shared/terminal/pty/lifecycle/terminal-host-cap-refusal'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import {
  NO_CREATE_WARNING,
  appendCreateWarningNote,
  createWarningFields
} from '../../../../shared/worktree/creation/create-warning-details'
import { readCreateWarningItems } from '../../../../shared/worktree/creation/create-warning-details-schema'
import {
  startRuntimeLocalWorktreeTerminals,
  type RuntimeLocalWorktreeTerminalPorts
} from './runtime-local-worktree-terminal-startup'

const worktree = folderWorkspaceToWorktree({
  id: 'ws1',
  projectGroupId: 'g1',
  name: 'feature',
  folderPath: '/work/feature',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
})

function ports(createTerminal: RuntimeLocalWorktreeTerminalPorts['createTerminal']) {
  return {
    canSpawn: true,
    createTerminal: vi.fn(createTerminal),
    pasteDraft: vi.fn(),
    sendFollowup: vi.fn(),
    provision: vi.fn(async () => ({ setupSpawned: false, setupTerminalHandle: null })),
    activate: vi.fn()
  }
}

describe('startRuntimeLocalWorktreeTerminals', () => {
  it('appends a refused startup after earlier notes, in the legacy words and typed', async () => {
    const result = await startRuntimeLocalWorktreeTerminals({
      request: {},
      repo: { id: 'g1' },
      worktree,
      startup: { command: 'claude' },
      createdWithAgent: 'claude',
      createWarning: appendCreateWarningNote(
        NO_CREATE_WARNING,
        'Copied 2 of 3 include paths.',
        (current, next) => (current ? `${current} ${next}` : next)
      ),
      ports: ports(async () => {
        throw new TerminalHostCapError(256, 256)
      })
    })

    expect(result.createWarning.warning).toBe(
      `Copied 2 of 3 include paths. Also failed to create the startup terminal for ${worktree.path}: The host is already running as many terminals as Orca allows. Close a terminal you no longer need, then try again. (256 of 256 terminals in use)`
    )
    expect(readCreateWarningItems(createWarningFields(result.createWarning))).toEqual([
      { kind: 'note', text: 'Copied 2 of 3 include paths.' },
      expect.objectContaining({
        kind: 'terminal_start_failed',
        terminal: 'startup',
        cause: { kind: 'terminal_host_cap', inUse: 256, limit: 256 },
        agent: 'claude'
      })
    ])
  })

  it('never reports or retries a started terminal because a later callback threw', async () => {
    const started: RuntimeTerminalCreate = {
      handle: 'term_1',
      worktreeId: worktree.id,
      title: null,
      tabId: 'tab_1',
      paneKey: 'tab_1:1',
      ptyId: 'pty_1'
    }
    const terminals = ports(async () => started)
    const result = await startRuntimeLocalWorktreeTerminals({
      request: {
        activate: true,
        onStartupTerminalCreated: () => {
          throw new Error('listener failed')
        }
      },
      repo: { id: 'g1' },
      worktree,
      startup: { command: 'claude' },
      createdWithAgent: 'claude',
      ports: terminals
    })

    expect(result).toMatchObject({
      didSpawnStartup: true,
      startupTerminalHandle: 'term_1',
      startupTerminalTabId: 'tab_1',
      startupTerminalPaneKey: 'tab_1:1',
      startupTerminalPtyId: 'pty_1'
    })
    expect(result.createWarning).toEqual({ items: [], complete: true })
    expect(terminals.createTerminal).toHaveBeenCalledTimes(1)
    // The window would otherwise start the same agent again.
    expect(terminals.activate).toHaveBeenCalledWith(
      'g1',
      worktree.id,
      undefined,
      undefined,
      undefined
    )
  })

  it('runs every post-start step even when an earlier one throws', async () => {
    const started: RuntimeTerminalCreate = {
      handle: 'term_1',
      worktreeId: worktree.id,
      title: null
    }
    const created = vi.fn(() => {
      throw new Error('listener failed')
    })
    const terminals = ports(async () => started)
    terminals.pasteDraft.mockImplementation(() => {
      throw new Error('paste failed')
    })
    const result = await startRuntimeLocalWorktreeTerminals({
      request: { onStartupTerminalCreated: created },
      repo: { id: 'g1' },
      worktree,
      startup: { command: 'claude' },
      draftPaste: { agent: 'claude', content: 'draft' },
      startupFollowup: { agent: 'claude', prompt: 'next' },
      ports: terminals
    })

    expect(created).toHaveBeenCalledWith(started)
    expect(terminals.pasteDraft).toHaveBeenCalledWith('term_1', {
      agent: 'claude',
      content: 'draft'
    })
    expect(terminals.sendFollowup).toHaveBeenCalledWith(
      'term_1',
      { agent: 'claude', prompt: 'next' },
      started
    )
    // Not activated and no agent: the started terminal is provisioned once, never reported.
    expect(result).toMatchObject({ didSpawnStartup: true, startupTerminalHandle: 'term_1' })
    expect(result.createWarning).toEqual({ items: [], complete: true })
    expect(terminals.createTerminal).toHaveBeenCalledTimes(1)
    expect(terminals.activate).not.toHaveBeenCalled()
    expect(terminals.provision).toHaveBeenCalledWith(
      expect.objectContaining({ primaryTerminalHandle: 'term_1', surfaceOwner: false })
    )
  })

  it('runs the draft paste and follow-up when the created callback is absent and a follow-up throws', async () => {
    const started: RuntimeTerminalCreate = {
      handle: 'term_2',
      worktreeId: worktree.id,
      title: null
    }
    const terminals = ports(async () => started)
    terminals.sendFollowup.mockImplementation(() => {
      throw new Error('follow-up failed')
    })
    const result = await startRuntimeLocalWorktreeTerminals({
      request: { activate: true },
      repo: { id: 'g1' },
      worktree,
      startup: { command: 'claude' },
      draftPaste: { agent: 'claude', content: 'draft' },
      startupFollowup: { agent: 'claude', prompt: 'next' },
      ports: terminals
    })

    expect(terminals.pasteDraft).toHaveBeenCalledTimes(1)
    expect(terminals.sendFollowup).toHaveBeenCalledTimes(1)
    expect(result.createWarning).toEqual({ items: [], complete: true })
    expect(terminals.activate).toHaveBeenCalledWith(
      'g1',
      worktree.id,
      undefined,
      undefined,
      undefined
    )
  })
})
