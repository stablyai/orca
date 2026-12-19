import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CodexAppServerConnectionHandlers } from '../codex-app-server-connection-types'
import { CodexAppServerTimeoutError } from '../codex-app-server-session'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { CodexSharedServerSkillsList } from './codex-shared-server-skills-list'

type SkillEntry = { name: string; path: string }

function readForceReload(params: unknown): boolean | undefined {
  return typeof params === 'object' &&
    params !== null &&
    'forceReload' in params &&
    typeof params.forceReload === 'boolean'
    ? params.forceReload
    : undefined
}

function readFirstCwd(params: unknown): string | undefined {
  if (typeof params !== 'object' || params === null || !('cwds' in params)) {
    return undefined
  }
  const { cwds } = params
  return Array.isArray(cwds) && typeof cwds[0] === 'string' ? cwds[0] : undefined
}

function skillsReply(cwd: string, skills: readonly SkillEntry[]) {
  return {
    data: [
      {
        cwd,
        skills: skills.map((s) => ({ name: s.name, path: s.path, enabled: true }))
      }
    ]
  }
}

describe('CodexSharedServerSkillsList', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('coalesces concurrent forced skills/list calls per shared server and cwd while isolating generations and failures', async () => {
    let physicalHandlers: CodexAppServerConnectionHandlers = {}
    const physicalLists: { cwd: string; forceReload?: boolean }[] = []
    const heldByCwd = new Map<string, PromiseWithResolvers<unknown>[]>()
    let failNext = false

    const pool = new CodexSharedServerPool(
      async (_launch, handlers = {}) => {
        physicalHandlers = handlers
        let closed = false
        return {
          pid: 42_000,
          get closed() {
            return closed
          },
          closeResult: { root: 'exited', tree: 'exited' },
          request: async (method, params, options) => {
            if (method === 'initialize') {
              const init = { userAgent: 'stub-codex' }
              options?.onReply?.(init)
              return init
            }
            if (method === 'skills/list') {
              const cwd = readFirstCwd(params) ?? ''
              physicalLists.push({ cwd, forceReload: readForceReload(params) })
              if (failNext) {
                failNext = false
                throw new Error('temporary skills/list failure')
              }
              const queue = heldByCwd.get(cwd)
              const deferred = queue?.shift()
              const answer = deferred
                ? await deferred.promise
                : skillsReply(cwd, [{ name: `skill-${cwd}`, path: `${cwd}/SKILL.md` }])
              options?.onReply?.(answer)
              return answer
            }
            options?.onReply?.({})
            return {}
          },
          notify: () => {},
          respond: () => true,
          respondWithError: () => {},
          close: async () => {
            closed = true
            handlers.onExit?.(new Error('closed'), { expected: true })
            return true
          }
        }
      },
      async () => true,
      () => undefined
    )

    const baseLaunch = {
      command: 'codex',
      args: ['app-server'],
      cwd: '/repo-a',
      env: { CODEX_HOME: '/tmp/codex-home' }
    }
    const leaseA = await pool.open(
      baseLaunch,
      {},
      { codexVersion: 'codex-cli 0.167.0', sessionId: 'a', skillRoots: [] }
    )
    const leaseB = await pool.open(
      baseLaunch,
      {},
      { codexVersion: 'codex-cli 0.167.0', sessionId: 'b', skillRoots: [] }
    )
    const leaseC = await pool.open(
      baseLaunch,
      {},
      { codexVersion: 'codex-cli 0.167.0', sessionId: 'c', skillRoots: [] }
    )

    try {
      // Gen 1: concurrent forced calls for /repo-a share one physical RPC; /repo-b stays separate.
      physicalHandlers.onNotification?.('skills/changed', {})
      const d1 = Promise.withResolvers<unknown>()
      heldByCwd.set('/repo-a', [d1])
      const reqA = leaseA.request('skills/list', { cwds: ['/repo-a'], forceReload: true })
      const reqB = leaseB.request('skills/list', { cwds: ['/repo-a'], forceReload: true })
      const reqC = leaseC.request('skills/list', { cwds: ['/repo-b'], forceReload: true })
      const gen1Answer = skillsReply('/repo-a', [{ name: 'gen1', path: '/repo-a/gen1/SKILL.md' }])
      d1.resolve(gen1Answer)
      expect(await Promise.all([reqA, reqB])).toEqual([gen1Answer, gen1Answer])
      await reqC
      expect(physicalLists).toEqual([
        { cwd: '/repo-a', forceReload: true },
        { cwd: '/repo-b', forceReload: true }
      ])

      // Gen 2 -> Gen 3 mid-flight: a late gen 2 answer must not join or poison gen 3.
      physicalHandlers.onNotification?.('skills/changed', {})
      const dGen2 = Promise.withResolvers<unknown>()
      const dGen3 = Promise.withResolvers<unknown>()
      heldByCwd.set('/repo-a', [dGen2, dGen3])
      const reqGen2 = leaseA.request('skills/list', { cwds: ['/repo-a'], forceReload: true })
      physicalHandlers.onNotification?.('skills/changed', {})
      const reqGen3 = leaseB.request('skills/list', { cwds: ['/repo-a'], forceReload: true })
      const staleAnswer = skillsReply('/repo-a', [
        { name: 'old-gen', path: '/repo-a/old/SKILL.md' }
      ])
      const freshAnswer = skillsReply('/repo-a', [
        { name: 'new-gen', path: '/repo-a/new/SKILL.md' }
      ])
      dGen2.resolve(staleAnswer)
      expect(await reqGen2).toEqual(staleAnswer)
      dGen3.resolve(freshAnswer)
      expect(await reqGen3).toEqual(freshAnswer)
      // Re-requesting in gen 3 gets the settled fresh answer without another physical RPC.
      expect(await leaseA.request('skills/list', { cwds: ['/repo-a'], forceReload: true })).toEqual(
        freshAnswer
      )
      expect(physicalLists).toHaveLength(4)

      // Gen 4: transient failure does not poison cache; retry reaches the server and succeeds.
      physicalHandlers.onNotification?.('skills/changed', {})
      failNext = true
      await expect(
        leaseA.request('skills/list', { cwds: ['/repo-a'], forceReload: true })
      ).rejects.toThrow('temporary skills/list failure')
      const recovered = await leaseB.request('skills/list', {
        cwds: ['/repo-a'],
        forceReload: true
      })
      expect(recovered).toEqual(
        skillsReply('/repo-a', [{ name: 'skill-/repo-a', path: '/repo-a/SKILL.md' }])
      )
      expect(physicalLists).toHaveLength(6)
    } finally {
      await Promise.all([leaseA.close(), leaseB.close(), leaseC.close()])
    }
  })

  it('does not settle a forced list whose folder reports unreadable SKILL.md files', async () => {
    const list = new CodexSharedServerSkillsList()
    list.noteChanged()
    const clean = skillsReply('/repo', [{ name: 'x', path: '/repo/x/SKILL.md' }])
    const run = vi
      .fn<(timeoutMs: number | null) => Promise<unknown>>()
      .mockResolvedValueOnce({
        data: [
          { cwd: '/repo', skills: [], errors: [{ path: '/repo/x/SKILL.md', message: 'EACCES' }] }
        ]
      })
      .mockResolvedValue(clean)

    await list.requestForced('/repo', run)
    // The skill can recover without a skills/changed event, so the next demand asks Codex again.
    expect(await list.requestForced('/repo', run)).toEqual(clean)
    expect(await list.requestForced('/repo', run)).toEqual(clean)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('preserves a joiner lease timeout budget when a shared forced skills/list transport times out', async () => {
    vi.useFakeTimers()
    let physicalHandlers: CodexAppServerConnectionHandlers = {}
    let physicalListCalls = 0
    const firstAttempt = Promise.withResolvers<unknown>()
    const secondAttempt = Promise.withResolvers<unknown>()

    const pool = new CodexSharedServerPool(
      async (_launch, handlers = {}) => {
        physicalHandlers = handlers
        let closed = false
        return {
          pid: 44_000,
          get closed() {
            return closed
          },
          closeResult: { root: 'exited', tree: 'exited' },
          request: async (method, _params, options) => {
            if (method === 'initialize') {
              const init = { userAgent: 'stub-codex' }
              options?.onReply?.(init)
              return init
            }
            if (method === 'skills/list') {
              physicalListCalls += 1
              const target = physicalListCalls === 1 ? firstAttempt : secondAttempt
              const answer = await target.promise
              options?.onReply?.(answer)
              return answer
            }
            options?.onReply?.({})
            return {}
          },
          notify: () => {},
          respond: () => true,
          respondWithError: () => {},
          close: async () => {
            closed = true
            handlers.onExit?.(new Error('closed'), { expected: true })
            return true
          }
        }
      },
      async () => true,
      () => undefined
    )

    const baseLaunch = {
      command: 'codex',
      args: ['app-server'],
      cwd: '/repo-timeout',
      env: { CODEX_HOME: '/tmp/codex-home' }
    }
    const leaseA = await pool.open(
      baseLaunch,
      {},
      { codexVersion: 'codex-cli 0.167.0', sessionId: 'timeout-a', skillRoots: [] }
    )
    const leaseB = await pool.open(
      baseLaunch,
      {},
      { codexVersion: 'codex-cli 0.167.0', sessionId: 'timeout-b', skillRoots: [] }
    )

    try {
      physicalHandlers.onNotification?.('skills/changed', {})
      const reqA = leaseA.request('skills/list', { cwds: ['/repo-timeout'], forceReload: true })
      const reqARejected = reqA.catch((error: unknown) => error)

      // Lease B joins 29 s into Lease A's request, sharing the same physical RPC.
      await vi.advanceTimersByTimeAsync(29_000)
      const reqB = leaseB.request('skills/list', { cwds: ['/repo-timeout'], forceReload: true })
      expect(physicalListCalls).toBe(1)

      // At 30 s, the shared transport times out: Lease A fails, but Lease B retries with its remaining budget.
      await vi.advanceTimersByTimeAsync(1_000)
      firstAttempt.reject(
        new CodexAppServerTimeoutError('codex app-server skills/list exceeded 30000ms')
      )
      expect(await reqARejected).toBeInstanceOf(CodexAppServerTimeoutError)

      await vi.waitFor(() => expect(physicalListCalls).toBe(2))
      const freshAnswer = skillsReply('/repo-timeout', [
        { name: 'survived-skill', path: '/repo-timeout/SKILL.md' }
      ])
      secondAttempt.resolve(freshAnswer)
      expect(await reqB).toEqual(freshAnswer)
    } finally {
      await Promise.all([leaseA.close(), leaseB.close()])
    }
  })
})
