import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resolveStructuredSessionHostTabId,
  retireStructuredAgentSessionTab
} from './structured-agent-session-host-tab-retirement'

// A bot side chat's tab only while a test names a showing; every other test closes a plain chat.
const tabs = vi.hoisted((): { showing: string | null; closes: string[] } => ({
  showing: null,
  closes: []
}))

vi.mock('./bot-side-chat-tab-close', () => ({
  botSideChatTab: () => (tabs.showing ? { bot: { id: 'bot-1' }, showing: tabs.showing } : null),
  closeBotSideChatTab: (_args: unknown, tab: { showing: string }) => {
    tabs.closes.push(tab.showing)
    return new Promise<boolean>(() => {})
  }
}))

const { closeSessionMock, callRuntimeRpcMock } = vi.hoisted(() => ({
  closeSessionMock: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  callRuntimeRpcMock: vi.fn<(...args: unknown[]) => Promise<unknown>>()
}))

vi.mock('../requests/structured-agent-session-close', () => ({
  closeStructuredAgentSession: (...args: unknown[]) => closeSessionMock(...args)
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

describe('structured-agent-session-host-tab-retirement', () => {
  beforeEach(() => {
    closeSessionMock.mockReset()
    callRuntimeRpcMock.mockReset()
    tabs.showing = null
    tabs.closes = []
  })

  it('targets reopened chat tab ids and falls back to canonical agent-session:<id>', () => {
    const reopenedTabId = 'agent-chat-tab-v1-reopened-123'
    expect(resolveStructuredSessionHostTabId('session-1', reopenedTabId)).toBe(reopenedTabId)
    expect(resolveStructuredSessionHostTabId('session-1', 'tab-local-1')).toBe(
      'agent-session:session-1'
    )
    expect(resolveStructuredSessionHostTabId('session-1')).toBe('agent-session:session-1')
  })

  it('closes the host tab without racing agentSession.close in parallel', async () => {
    const reopenedTabId = 'agent-chat-tab-v1-reopened-456'
    callRuntimeRpcMock.mockResolvedValueOnce({ closed: true })

    const closed = await retireStructuredAgentSessionTab({
      target: { kind: 'local' },
      worktreeId: 'repo-1::/tmp/wt-1',
      sessionId: 'session-1',
      hostTabId: reopenedTabId
    })

    expect(closed).toBe(true)
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)
    expect(callRuntimeRpcMock).toHaveBeenCalledWith(
      { kind: 'local' },
      'session.tabs.close',
      expect.objectContaining({ tabId: reopenedTabId, reason: 'user' })
    )
    expect(closeSessionMock).not.toHaveBeenCalled()
  })

  it('falls back to agentSession.close on local tab_not_found so the provider stops cleanly', async () => {
    const tabNotFound = Object.assign(new Error('tab_not_found'), { code: 'tab_not_found' })
    callRuntimeRpcMock.mockRejectedValueOnce(tabNotFound)
    closeSessionMock.mockResolvedValueOnce({ closed: true })

    const closed = await retireStructuredAgentSessionTab({
      target: { kind: 'local' },
      worktreeId: 'repo-1::/tmp/wt-1',
      sessionId: 'session-1'
    })

    expect(closed).toBe(true)
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)
    expect(closeSessionMock).toHaveBeenCalledWith({ kind: 'local' }, 'session-1')
  })

  it('does not call unfenced agentSession.close when a paired close hits tab_not_found', async () => {
    const tabNotFound = Object.assign(new Error('tab_not_found'), { code: 'tab_not_found' })
    callRuntimeRpcMock.mockRejectedValueOnce(tabNotFound)

    const closed = await retireStructuredAgentSessionTab({
      target: { kind: 'environment', environmentId: 'paired-mac' },
      worktreeId: 'repo-1::/tmp/wt-1',
      sessionId: 'session-1',
      hostTabId: 'agent-session:session-1'
    })

    expect(closed).toBe(true)
    expect(closeSessionMock).not.toHaveBeenCalled()
  })

  it('closes provisional local launches directly via agentSession.close without spurious tab_not_found', async () => {
    closeSessionMock.mockResolvedValueOnce({ closed: true })

    const closed = await retireStructuredAgentSessionTab({
      target: { kind: 'local' },
      worktreeId: 'repo-1::/tmp/wt-1',
      sessionId: 'session-1',
      provisional: true
    })

    expect(closed).toBe(true)
    expect(callRuntimeRpcMock).not.toHaveBeenCalled()
    expect(closeSessionMock).toHaveBeenCalledWith({ kind: 'local' }, 'session-1')
  })

  it('returns false without closing the provider when the host refuses tab close', async () => {
    callRuntimeRpcMock.mockResolvedValueOnce({ refused: true })

    const closed = await retireStructuredAgentSessionTab({
      target: { kind: 'local' },
      worktreeId: 'repo-1::/tmp/wt-1',
      sessionId: 'session-1'
    })

    expect(closed).toBe(false)
    expect(closeSessionMock).not.toHaveBeenCalled()
  })
})

// A bot side chat's close is shared by repeats of the same showing, never by a showing reopened since.
describe("closing a bot side chat's tab", () => {
  const close = () =>
    void retireStructuredAgentSessionTab({
      target: { kind: 'local' },
      worktreeId: 'folder:w1',
      sessionId: 'side-1'
    })

  beforeEach(() => {
    tabs.closes = []
  })

  it('shares one request between closes of one showing, and sends one for a showing reopened since', () => {
    tabs.showing = 'first'
    close()
    close()
    expect(tabs.closes).toEqual(['first'])

    // Reopened while the first close is still pending: its x is a new close.
    tabs.showing = 'second'
    close()
    expect(tabs.closes).toEqual(['first', 'second'])
  })
})
