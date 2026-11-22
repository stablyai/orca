import { describe, expect, it, vi } from 'vitest'
import { createBotWorkspaceSessions, setBotWorkspaceRecoveryHooks } from './bot-workspace-sessions'

const TARGET = {
  runId: 'cbr_0123456789abcdef01234567',
  workspaceId: 'cbw_0123456789abcdef01234567'
}

function memoryStore(saved: Record<string, typeof TARGET> = {}) {
  const entries = new Map(Object.entries(saved))
  return {
    entries,
    load: async () => new Map(entries),
    set: async (sandboxId: string, target: typeof TARGET | null) => {
      if (target) {
        entries.set(sandboxId, target)
      } else {
        entries.delete(sandboxId)
      }
    }
  }
}

function setup(access: 'ok' | 'ended' | 'fencing', store = memoryStore()) {
  let clock = 1_795_000_000_000
  const checkAccess = vi.fn(async () =>
    access === 'ok'
      ? { ok: true as const, value: {} }
      : {
          ok: false as const,
          error: {
            code: 'takeover_not_active' as const,
            reason: 'no_takeover',
            status: 403,
            ...(access === 'fencing' ? { retryable: true } : {})
          }
        }
  )
  const hooks = {
    sandboxIdFor: vi.fn((environmentId: string) => (environmentId === 'env_bot' ? 'sbx_1' : null)),
    recover: vi.fn(async () => 'repaired'),
    closeSession: vi.fn(),
    notifyEnded: vi.fn()
  }
  setBotWorkspaceRecoveryHooks(hooks)
  const sessions = createBotWorkspaceSessions({
    checkAccess,
    openGrant: vi.fn(),
    store,
    now: () => clock
  })
  return { sessions, checkAccess, hooks, store, advance: (ms: number) => (clock += ms) }
}

describe('bot workspace sessions on a dropped connection', () => {
  it('closes the session and says the takeover ended when access is gone', async () => {
    const { sessions, hooks, store } = setup('ended')
    await sessions.remember('sbx_1', TARGET)
    await sessions.noteFailure('env_bot')
    expect(hooks.recover).not.toHaveBeenCalled()
    expect(hooks.closeSession).toHaveBeenCalledWith('env_bot')
    expect(hooks.notifyEnded).toHaveBeenCalledWith('env_bot', TARGET)
    // Forgotten, on disk too: a later failure is an ordinary server's again.
    expect(sessions.noteFailure('env_bot')).toBeNull()
    expect(store.entries.size).toBe(0)
  })

  it('still checks access for a workspace opened before a restart', async () => {
    const { sessions, hooks } = setup('ended', memoryStore({ sbx_1: TARGET }))
    await sessions.ready()
    await sessions.noteFailure('env_bot')
    expect(hooks.notifyEnded).toHaveBeenCalledWith('env_bot', TARGET)
  })

  it('wakes, re-pairs and reconnects through the recovery while the takeover holds', async () => {
    const { sessions, hooks } = setup('ok')
    await sessions.remember('sbx_1', TARGET)
    await sessions.noteFailure('env_bot')
    expect(hooks.recover).toHaveBeenCalledWith('env_bot')
    expect(hooks.closeSession).not.toHaveBeenCalled()
  })

  it('waits while the takeover is still fencing, and checks once per burst of failures', async () => {
    const { sessions, checkAccess, hooks, advance } = setup('fencing')
    await sessions.remember('sbx_1', TARGET)
    await Promise.all([sessions.noteFailure('env_bot'), sessions.noteFailure('env_bot')])
    expect(sessions.noteFailure('env_bot')).toBeNull()
    expect(checkAccess).toHaveBeenCalledTimes(1)
    expect(hooks.closeSession).not.toHaveBeenCalled()
    advance(30_000)
    await sessions.noteFailure('env_bot')
    expect(checkAccess).toHaveBeenCalledTimes(2)
  })

  it('leaves every other server to the ordinary recovery', () => {
    const { sessions } = setup('ok')
    expect(sessions.noteFailure('env_other')).toBeNull()
  })
})
