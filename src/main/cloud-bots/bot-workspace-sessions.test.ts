import { describe, expect, it, vi } from 'vitest'
import { createBotWorkspaceSessions, setBotWorkspaceRecoveryHooks } from './bot-workspace-sessions'

const TARGET = {
  runId: 'cbr_0123456789abcdef01234567',
  workspaceId: 'cbw_0123456789abcdef01234567'
}

const OWNER = 'user_1/org_a'
type Entry = { target: typeof TARGET & { sandboxId?: string }; owner: string }

function memoryStore(saved: Record<string, Entry> = {}) {
  const entries = new Map(Object.entries(saved))
  return {
    entries,
    load: async () => new Map(entries),
    set: async (sandboxId: string, entry: Entry | null) => {
      if (entry) {
        entries.set(sandboxId, entry)
      } else {
        entries.delete(sandboxId)
      }
    }
  }
}

function setup(access: 'ok' | 'ended' | 'fencing', store = memoryStore()) {
  let clock = 1_795_000_000_000
  let owner: string | null = OWNER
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
    // The renderer binds the paired server to its sandbox right after pairing.
    environmentsBySandbox: vi.fn(async () => new Map([['sbx_1', 'env_bot']])),
    recover: vi.fn(async () => 'repaired'),
    closeSession: vi.fn(),
    notifyEnded: vi.fn()
  }
  setBotWorkspaceRecoveryHooks(hooks)
  const sessions = createBotWorkspaceSessions({
    checkAccess,
    openGrant: vi.fn(),
    store,
    owner: () => owner,
    now: () => clock
  })
  return {
    sessions,
    checkAccess,
    hooks,
    store,
    advance: (ms: number) => (clock += ms),
    switchTo: (next: string | null) => (owner = next)
  }
}

describe('bot workspace sessions on a dropped connection', () => {
  it('closes the session and says the takeover ended when access is gone', async () => {
    const { sessions, hooks, store } = setup('ended')
    await sessions.remember('sbx_1', TARGET)
    sessions.noteFailure('env_bot')
    await sessions.idle()
    expect(hooks.recover).not.toHaveBeenCalled()
    expect(hooks.closeSession).toHaveBeenCalledWith('env_bot')
    expect(hooks.notifyEnded).toHaveBeenCalledWith('env_bot', TARGET)
    // Forgotten, on disk too: a later failure is an ordinary server's again.
    expect(sessions.noteFailure('env_bot')).toBeNull()
    expect(store.entries.size).toBe(0)
  })

  it('ends a kept old disk without forgetting the same workspace’s takeover (open_saved_work)', async () => {
    const { sessions, checkAccess, hooks, store } = setup('ended')
    const saved = { ...TARGET, sandboxId: 'sbx_1' }
    // The kept old disk (bound to env_bot) and the person's current takeover of the same workspace.
    await sessions.remember('sbx_1', saved)
    await sessions.remember('sbx_2', TARGET)
    sessions.noteFailure('env_bot')
    await sessions.idle()
    // Access is checked for the old disk itself, and only it is forgotten.
    expect(checkAccess).toHaveBeenCalledWith(saved)
    expect(hooks.notifyEnded).toHaveBeenCalledWith('env_bot', saved)
    expect([...store.entries.keys()]).toEqual(['sbx_2'])
  })

  it('still checks access for a workspace opened before a restart', async () => {
    const { sessions, hooks } = setup(
      'ended',
      memoryStore({ sbx_1: { target: TARGET, owner: OWNER } })
    )
    await sessions.ready()
    // Known from the saved bindings: handled here, not by the ordinary recovery.
    const handled = sessions.noteFailure('env_bot')
    expect(handled).not.toBeNull()
    await handled
    expect(hooks.notifyEnded).toHaveBeenCalledWith('env_bot', TARGET)
  })

  it('wakes, re-pairs and reconnects through the recovery while the takeover holds', async () => {
    const { sessions, hooks } = setup('ok')
    await sessions.remember('sbx_1', TARGET)
    sessions.noteFailure('env_bot')
    await sessions.idle()
    expect(hooks.recover).toHaveBeenCalledWith('env_bot')
    expect(hooks.closeSession).not.toHaveBeenCalled()
  })

  it('waits while the takeover is still fencing, and checks once per burst of failures', async () => {
    const { sessions, checkAccess, hooks, advance } = setup('fencing')
    await sessions.remember('sbx_1', TARGET)
    sessions.noteFailure('env_bot')
    sessions.noteFailure('env_bot')
    await sessions.idle()
    expect(sessions.noteFailure('env_bot')).toBeNull()
    expect(checkAccess).toHaveBeenCalledTimes(1)
    expect(hooks.closeSession).not.toHaveBeenCalled()
    advance(30_000)
    await sessions.noteFailure('env_bot')
    expect(checkAccess).toHaveBeenCalledTimes(2)
  })

  it('leaves every other server to the ordinary recovery, looking it up once', async () => {
    const { sessions, checkAccess, hooks } = setup('ok')
    await sessions.remember('sbx_1', TARGET)
    await sessions.ready()
    const reads = hooks.environmentsBySandbox.mock.calls.length
    expect(sessions.noteFailure('env_other')).toBeNull()
    await sessions.idle()
    expect(sessions.noteFailure('env_other')).toBeNull()
    expect(hooks.environmentsBySandbox).toHaveBeenCalledTimes(reads + 1)
    expect(checkAccess).not.toHaveBeenCalled()
  })

  it('ignores a workspace another account or team opened', async () => {
    const { sessions, checkAccess, switchTo } = setup('ended')
    await sessions.remember('sbx_1', TARGET)
    switchTo('user_1/org_b')
    expect(sessions.noteFailure('env_bot')).toBeNull()
    expect(await sessions.grantFor('sbx_1')).toBeNull()
    await sessions.idle()
    expect(checkAccess).not.toHaveBeenCalled()
  })
})
