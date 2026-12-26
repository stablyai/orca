import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { RuntimeClient } from '../runtime/client'
import { TAB_WINDOW_MOVE_HANDLERS } from './tab-window-move-command'

const WORKTREE = 'repo::branch'
const SESSION = 'sess-chat-1'

function clientListing(snapshot: unknown): RuntimeClient {
  const client = new RuntimeClient('/mock/orca')
  vi.spyOn(client, 'call').mockImplementation(async (method: string) => ({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'mock-host' },
    result:
      method === 'session.tabs.listAll'
        ? { snapshots: [snapshot] }
        : { ok: true, windowKey: 'window-2' }
  }))
  return client
}

describe('tab move chat tab ids', () => {
  const snapshot = {
    worktree: WORKTREE,
    tabs: [
      { type: 'terminal', id: 'term-tab', isActive: false },
      { type: 'agent-session', id: `agent-session:${SESSION}`, sessionId: SESSION, isActive: true }
    ],
    tabGroups: [{ id: 'group-1', tabOrder: ['term-tab', `agent-session:${SESSION}`] }]
  }

  it.each([
    [`structured-agent-session-${SESSION}`, `structured-agent-session-${SESSION}`],
    [`agent-session:${SESSION}`, `structured-agent-session-${SESSION}`],
    [
      `orcaTabId: structured-agent-session-${SESSION}\ntabKind: chat\norcaSessionId: ${SESSION}`,
      `structured-agent-session-${SESSION}`
    ]
  ])('moves the chat layout tab for %j', async (input, layoutTabId) => {
    const client = clientListing(snapshot)
    await TAB_WINDOW_MOVE_HANDLERS['tab move']({
      flags: new Map<string, string | boolean>([
        ['tab', input],
        ['new-window', true]
      ]),
      client,
      cwd: '.',
      json: true
    })
    expect(client.call).toHaveBeenLastCalledWith('window.claim', {
      item: {
        kind: 'tab',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: WORKTREE,
        tabId: layoutTabId
      },
      target: 'new-window',
      cause: 'agent',
      select: false
    })
  })

  it('keeps the reopened chat tab id that both the inventory and the layout use', async () => {
    const reopened = 'agent-chat-tab-v1-reopened'
    const client = clientListing({
      worktree: WORKTREE,
      tabs: [{ type: 'agent-session', id: reopened, sessionId: SESSION, isActive: true }],
      tabGroups: [{ id: 'group-1', tabOrder: [reopened] }]
    })
    await TAB_WINDOW_MOVE_HANDLERS['tab move']({
      flags: new Map<string, string | boolean>([
        ['tab', `orcaTabId: ${reopened}\ntabKind: chat\norcaSessionId: ${SESSION}`],
        ['new-window', true]
      ]),
      client,
      cwd: '.',
      json: true
    })
    expect(client.call).toHaveBeenLastCalledWith(
      'window.claim',
      expect.objectContaining({ item: expect.objectContaining({ tabId: reopened }) })
    )
  })
})
