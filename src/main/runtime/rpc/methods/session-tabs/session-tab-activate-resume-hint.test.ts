import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../core'

const target = vi.hoisted(() => ({ watched: false }))
vi.mock('./session-tab-target', () => ({
  resolveSessionTabTarget: async () => ({
    list: async () => ({ tabs: [] }),
    person: undefined,
    watched: target.watched,
    clientNavigationId: 'nav-1'
  })
}))
vi.mock('../../../session-tabs/chat/agent-session-tab-identity', () => ({
  resolveChatTabActivation: (_tabs: unknown, tabId: string) => tabId
}))
vi.mock('./session-tabs-inventory', () => ({
  projectSessionTabsForClient: (result: object) => result
}))

const { SESSION_TAB_MUTATION_METHODS } = await import('./session-tab-mutation-methods')
const activate = SESSION_TAB_MUTATION_METHODS.find((m) => m.name === 'session.tabs.activate')!

const HINT = { agent: 'claude', providerSession: { key: 'session_id', id: 'saved-conversation' } }

async function call(params: Record<string, unknown>): Promise<unknown> {
  let resumeHint: unknown = 'not-called'
  const context: RpcContext = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.tabs.activate only reaches answerLayoutWrite and activateMobileSessionTab on runtime here; the target and projection are mocked.
    runtime: {
      // Layout writes answer through the runtime on the main-owned layout path; no frames here.
      answerLayoutWrite: async (request: () => Promise<object>) => ({
        ...(await request()),
        frameSeq: 0
      }),
      activateMobileSessionTab: async (
        _worktree: string,
        _tabId: string,
        _leafId: string | undefined,
        options: { resumeHint?: unknown }
      ) => {
        resumeHint = options.resumeHint
        return { tabs: [] }
      }
    } as unknown as RpcContext['runtime']
  }
  await activate.handler(
    activate.params!.parse({ worktree: 'wt', tabId: 'web-terminal-x', ...params }),
    context
  )
  return resumeHint
}

describe('session.tabs.activate resume hint', () => {
  beforeEach(() => {
    target.watched = false
  })

  it('passes the caller’s own hint, with only the agent and session id', async () => {
    const hint = await call({
      intent: 'user',
      resumeHint: {
        ...HINT,
        providerSession: { ...HINT.providerSession, cwd: '/elsewhere', transcriptPath: '/t.jsonl' }
      }
    })
    expect(hint).toEqual(HINT)
  })

  it('refuses a bot-link caller’s hint', async () => {
    const hint = await call({
      intent: 'user',
      navigation: 'caller',
      botLinkTarget: {
        botId: 'bot-1',
        conversation: { source: 'slack', externalId: 'thread-1' },
        leadSessionId: 'lead-1',
        sessionId: 'session-1',
        worktreeId: 'wt'
      },
      resumeHint: HINT
    })
    expect(hint).toBeUndefined()
  })

  it('refuses a hint aimed at another person’s list', async () => {
    target.watched = true
    expect(await call({ intent: 'user', resumeHint: HINT })).toBeUndefined()
  })
})
