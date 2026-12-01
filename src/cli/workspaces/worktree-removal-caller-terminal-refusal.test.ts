import { describe, expect, it, vi } from 'vitest'
import { FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  RUNTIME_SOURCE_ID_ENV,
  RUNTIME_SOURCE_INCARNATION_ENV,
  RUNTIME_SOURCE_PROFILE_PATH_ENV
} from '../../shared/remote-runtime/host-catalog/runtime-source-env'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { WORKTREE_HANDLERS } from './worktree'
import {
  refuseRemovalFromOwnTerminal,
  type CallerTerminalLookupClient
} from './worktree-removal-caller-terminal-refusal'

const target = { id: 'repo-1::/work/probe', path: '/work/probe', hostId: 'local' as const }

const terminals: Record<string, { worktreeId: string; executionHostId: 'local' | 'ssh:box' }> = {
  term_self: { worktreeId: 'repo-1::/work/probe', executionHostId: 'local' },
  term_win: { worktreeId: 'repo-1::c:/work/probe', executionHostId: 'local' },
  term_folder: { worktreeId: 'folder:f1', executionHostId: 'local' },
  term_twin: { worktreeId: 'repo-1::/work/probe', executionHostId: 'ssh:box' }
}

const panes: Record<
  string,
  { handle: string; worktreeId: string; executionHostId: 'local' | 'ssh:box'; connected: boolean }
> = {
  'tab-1:leaf-1': {
    handle: 'term_reminted',
    worktreeId: 'repo-1::/work/probe',
    executionHostId: 'local',
    connected: true
  },
  'tab-dead:leaf-dead': {
    handle: 'term_dead',
    worktreeId: 'repo-1::/work/probe',
    executionHostId: 'local',
    connected: false
  }
}

const chats: Record<string, string> = {
  'orca_session_id:sess-self': 'repo-1::/work/probe',
  'orca_session_id:sess-folder': 'folder:f1'
}

const lookupFailures: Record<string, string> = {
  structworker_1: 'terminal_unsupported_for_agent_session',
  term_unreachable: 'runtime_unavailable'
}

function makeHost(
  overrides: { isRemote?: boolean; userDataPath?: string } = {}
): CallerTerminalLookupClient {
  async function call(
    method: 'terminal.show',
    params: { terminal: string }
  ): Promise<{ result: { terminal: { worktreeId: string; executionHostId: 'local' | 'ssh:box' } } }>
  async function call(
    method: 'terminal.resolvePane',
    params: { paneKey: string }
  ): Promise<{
    result: {
      terminal: {
        handle: string
        worktreeId: string
        executionHostId: 'local' | 'ssh:box'
        connected: boolean
      }
    }
  }>
  async function call(
    method: 'orchestration.partyLocation',
    params: { address: string }
  ): Promise<{
    result: { location: { kind: 'chat'; sessionId: string; worktreeId: string } | null }
  }>
  async function call(
    method: 'terminal.show' | 'terminal.resolvePane' | 'orchestration.partyLocation',
    params: { terminal?: string; paneKey?: string; address?: string }
  ): Promise<{ result: unknown }> {
    if (method === 'terminal.show') {
      const handle = params.terminal ?? ''
      const terminal = terminals[handle]
      if (!terminal) {
        const code = lookupFailures[handle] ?? 'terminal_handle_stale'
        throw new RuntimeClientError(code, code)
      }
      return { result: { terminal } }
    }
    if (method === 'terminal.resolvePane') {
      const paneKey = params.paneKey ?? ''
      const terminal = panes[paneKey]
      if (!terminal) {
        const code = paneKey === 'pane-unreachable' ? 'runtime_unavailable' : 'terminal_not_found'
        throw new RuntimeClientError(code, code)
      }
      return { result: { terminal } }
    }
    const address = params.address ?? ''
    if (address === 'orca_session_id:sess-unreachable') {
      throw new RuntimeClientError('runtime_unavailable', 'runtime_unavailable')
    }
    const worktreeId = chats[address]
    return {
      result: {
        location: worktreeId ? { kind: 'chat', sessionId: address, worktreeId } : null
      }
    }
  }
  return {
    isRemote: overrides.isRemote ?? false,
    userDataPath: overrides.userDataPath ?? '/profile/current',
    call
  }
}

describe('refuseRemovalFromOwnTerminal', () => {
  const host = makeHost()

  it('refuses when the calling terminal belongs to the target worktree or folder workspace', async () => {
    await expect(
      refuseRemovalFromOwnTerminal(host, target, { ORCA_TERMINAL_HANDLE: 'term_self' })
    ).rejects.toMatchObject({
      code: 'caller_terminal_in_target_workspace',
      message: expect.stringContaining('term_self'),
      data: { callerTerminal: 'term_self', worktreeId: target.id }
    })

    await expect(
      refuseRemovalFromOwnTerminal(
        host,
        { id: 'repo-1::C:\\work\\probe', path: 'C:\\work\\probe', hostId: 'local' },
        { ORCA_TERMINAL_HANDLE: 'term_win' }
      )
    ).rejects.toMatchObject({ code: 'caller_terminal_in_target_workspace' })

    await expect(
      refuseRemovalFromOwnTerminal(
        host,
        { id: 'folder:f1' },
        { ORCA_TERMINAL_HANDLE: 'term_folder' }
      )
    ).rejects.toMatchObject({ code: 'caller_terminal_in_target_workspace' })
  })

  it('recovers via ORCA_PANE_KEY when ORCA_TERMINAL_HANDLE is stale after a restart', async () => {
    await expect(
      refuseRemovalFromOwnTerminal(host, target, {
        ORCA_TERMINAL_HANDLE: 'term_stale_after_restart',
        ORCA_PANE_KEY: 'tab-1:leaf-1'
      })
    ).rejects.toMatchObject({
      code: 'caller_terminal_in_target_workspace',
      message: expect.stringContaining('term_reminted'),
      data: { callerTerminal: 'term_reminted', worktreeId: target.id }
    })

    await expect(
      refuseRemovalFromOwnTerminal(host, target, { ORCA_PANE_KEY: 'tab-dead:leaf-dead' })
    ).resolves.toBeUndefined()
  })

  it('refuses when a structured chat session belongs to the target workspace on the same host', async () => {
    await expect(
      refuseRemovalFromOwnTerminal(host, target, {
        ORCA_TERMINAL_HANDLE: 'structworker_1',
        ORCA_AGENT_SESSION_ID: 'sess-self'
      })
    ).rejects.toMatchObject({
      code: 'caller_session_in_target_workspace',
      message: expect.stringContaining('orca_session_id:sess-self'),
      data: { callerSession: 'orca_session_id:sess-self', worktreeId: target.id }
    })

    await expect(
      refuseRemovalFromOwnTerminal(
        host,
        { id: 'folder:f1' },
        { ORCA_AGENT_SESSION_ID: 'sess-folder' }
      )
    ).rejects.toMatchObject({ code: 'caller_session_in_target_workspace' })

    await expect(
      refuseRemovalFromOwnTerminal(
        host,
        { id: 'repo-1::/work/probe', hostId: 'ssh:box' },
        { ORCA_AGENT_SESSION_ID: 'sess-self' }
      )
    ).resolves.toBeUndefined()
  })

  it('lets removal proceed for another host, another Orca profile, remote targets, or no caller env', async () => {
    await expect(
      refuseRemovalFromOwnTerminal(host, target, { ORCA_TERMINAL_HANDLE: 'term_twin' })
    ).resolves.toBeUndefined()
    await expect(refuseRemovalFromOwnTerminal(host, target, {})).resolves.toBeUndefined()
    await expect(
      refuseRemovalFromOwnTerminal(makeHost({ isRemote: true }), target, {
        ORCA_TERMINAL_HANDLE: 'term_self'
      })
    ).resolves.toBeUndefined()
    await expect(
      refuseRemovalFromOwnTerminal(host, target, {
        ORCA_PANE_KEY: 'tab-1:leaf-1',
        ORCA_AGENT_SESSION_ID: 'sess-self',
        [RUNTIME_SOURCE_ID_ENV]: 'other-install',
        [RUNTIME_SOURCE_INCARNATION_ENV]: 'inc-1',
        [RUNTIME_SOURCE_PROFILE_PATH_ENV]: '/profile/other'
      })
    ).resolves.toBeUndefined()
  })

  it('skips only missing-terminal/session errors and surfaces runtime_unavailable', async () => {
    await expect(
      refuseRemovalFromOwnTerminal(host, target, { ORCA_TERMINAL_HANDLE: 'structworker_1' })
    ).resolves.toBeUndefined()
    await expect(
      refuseRemovalFromOwnTerminal(host, target, { ORCA_TERMINAL_HANDLE: 'term_unreachable' })
    ).rejects.toMatchObject({ code: 'runtime_unavailable' })
    await expect(
      refuseRemovalFromOwnTerminal(host, target, { ORCA_PANE_KEY: 'pane-unreachable' })
    ).rejects.toMatchObject({ code: 'runtime_unavailable' })
    await expect(
      refuseRemovalFromOwnTerminal(host, target, { ORCA_AGENT_SESSION_ID: 'sess-unreachable' })
    ).rejects.toMatchObject({ code: 'runtime_unavailable' })
  })

  it('blocks worktree.rm and folderWorkspace.delete in worktree rm before mutating the host', async () => {
    const previousHandle = process.env.ORCA_TERMINAL_HANDLE
    const previousPaneKey = process.env.ORCA_PANE_KEY
    process.env.ORCA_TERMINAL_HANDLE = 'term_self'
    delete process.env.ORCA_PANE_KEY
    const client = new RuntimeClient('/profile/current')
    const call = vi.spyOn(client, 'call').mockImplementation(async (method) => {
      if (method === 'worktree.show') {
        return {
          id: '1',
          ok: true,
          result: { worktree: target },
          _meta: { runtimeId: 'r1' }
        }
      }
      if (method === 'status.get') {
        return {
          id: '1',
          ok: true,
          result: { capabilities: [FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY] },
          _meta: { runtimeId: 'r1' }
        }
      }
      if (method === 'terminal.show') {
        const handle = process.env.ORCA_TERMINAL_HANDLE ?? ''
        return {
          id: '2',
          ok: true,
          result: { terminal: terminals[handle] },
          _meta: { runtimeId: 'r1' }
        }
      }
      throw new Error(`Unexpected mutation RPC: ${method}`)
    })

    try {
      await expect(
        WORKTREE_HANDLERS['worktree rm']!({
          client,
          cwd: '/work/probe',
          flags: new Map<string, string | boolean>([
            ['worktree', 'path:/work/probe'],
            ['force', true]
          ]),
          json: true
        })
      ).rejects.toMatchObject({ code: 'caller_terminal_in_target_workspace' })
      expect(call.mock.calls.map(([method]) => method)).not.toContain('worktree.rm')

      call.mockClear()
      process.env.ORCA_TERMINAL_HANDLE = 'term_folder'
      await expect(
        WORKTREE_HANDLERS['worktree rm']!({
          client,
          cwd: '/work/folder',
          flags: new Map<string, string | boolean>([['worktree', 'folder:f1']]),
          json: true
        })
      ).rejects.toMatchObject({ code: 'caller_terminal_in_target_workspace' })
      expect(call.mock.calls.map(([method]) => method)).not.toContain('folderWorkspace.delete')
    } finally {
      if (previousHandle === undefined) {
        delete process.env.ORCA_TERMINAL_HANDLE
      } else {
        process.env.ORCA_TERMINAL_HANDLE = previousHandle
      }
      if (previousPaneKey !== undefined) {
        process.env.ORCA_PANE_KEY = previousPaneKey
      }
      vi.restoreAllMocks()
    }
  })
})
