import { describe, expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { StructuredSessionWaitReasons } from './structured-agent-session-wait-reasons'

function summary(
  sessionId: string,
  overrides: Partial<AgentSessionStatusSummary> = {}
): AgentSessionStatusSummary {
  return {
    sessionId,
    workspaceId: 'wt-1',
    agent: 'claude',
    status: 'working',
    statusStartedAt: 1_000,
    personSentAt: 900,
    latestPrompt: 'Ship PR #96872',
    updatedAt: 1_100,
    ...overrides
  }
}

describe('StructuredSessionWaitReasons', () => {
  it('isolates wait reasons per native chat session in the same workspace', () => {
    const store = new StructuredSessionWaitReasons()
    store.set('sess-a', 'Waiting on CI', summary('sess-a'), 1_200)
    store.set('sess-b', 'Waiting on review', summary('sess-b'), 1_201)

    expect(store.get('sess-a')).toBe('Waiting on CI')
    expect(store.get('sess-b')).toBe('Waiting on review')

    store.set('sess-a', null, summary('sess-a'), 1_300)
    expect(store.get('sess-a')).toBeUndefined()
    expect(store.get('sess-b')).toBe('Waiting on review')
  })

  it('survives routine polling and origin CLI completion, then clears on resume, finish, or close', () => {
    const store = new StructuredSessionWaitReasons()
    const origin = summary('sess-a', {
      toolName: 'Bash',
      toolInput: 'orca agent wait-reason "Waiting on CI"'
    })
    store.set('sess-a', 'Waiting on CI', origin, 1_200)

    // Origin command update and routine CI status checks keep wait reason active.
    expect(store.reconcile('sess-a', origin)).toBe('Waiting on CI')
    // Routine CI status checks and attention prompts do not falsely clear while waiting.
    expect(
      store.reconcile(
        'sess-a',
        summary('sess-a', {
          toolName: 'Bash',
          toolInput: 'gh pr checks 42',
          updatedAt: 2_000
        })
      )
    ).toBe('Waiting on CI')
    expect(
      store.reconcile(
        'sess-a',
        summary('sess-a', {
          status: 'attention',
          statusStartedAt: 2_050,
          updatedAt: 2_050
        })
      )
    ).toBe('Waiting on CI')

    // Replays keep wait reason active.
    expect(
      store.reconcile('sess-a', summary('sess-a', { status: 'idle', updatedAt: 2_100 }), {
        replay: true
      })
    ).toBe('Waiting on CI')

    // Substantive work tool clears wait reason.
    expect(
      store.reconcile('sess-a', summary('sess-a', { toolName: 'edit_file', updatedAt: 3_000 }))
    ).toBeUndefined()
    expect(store.get('sess-a')).toBeUndefined()

    // A new user follow-up prompt clears wait reason.
    store.set('sess-a', 'Waiting on review', summary('sess-a', { personSentAt: 3_100 }), 3_200)
    expect(
      store.reconcile('sess-a', summary('sess-a', { personSentAt: 4_000, updatedAt: 4_000 }))
    ).toBeUndefined()

    // Finishing the turn clears wait reason set while running.
    store.set('sess-a', 'Waiting on CI', summary('sess-a', { personSentAt: 4_000 }), 4_100)
    expect(
      store.reconcile(
        'sess-a',
        summary('sess-a', { status: 'idle', personSentAt: 4_000, updatedAt: 5_000 })
      )
    ).toBeUndefined()

    // Forgetting on close/revoke clears wait reason.
    store.set('sess-a', 'Waiting on CI', summary('sess-a'), 5_100)
    expect(store.forget('sess-a')).toBe(true)
    expect(store.get('sess-a')).toBeUndefined()
  })
})
