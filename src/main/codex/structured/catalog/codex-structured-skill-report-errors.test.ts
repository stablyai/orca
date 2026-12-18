import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CodexAppServerConnectionHandlers } from '../../app-server/codex-app-server-connection-types'
import { CodexSharedServerPool } from '../../app-server/shared-servers/codex-shared-server-pool'
import { CodexSkillReport } from './codex-structured-skill-report'

const WORKSPACE = '/tmp/codex-skills-workspace'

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

function skillsReply(cwd: string, skills: readonly { name: string; path: string }[]) {
  return {
    data: [
      {
        cwd,
        skills: skills.map((s) => ({ name: s.name, path: s.path, enabled: true }))
      }
    ]
  }
}

describe('CodexSkillReport error retention and paused shared-lease invalidation', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keeps error-bearing skill lists pending and fail-closed while clean empty lists settle', async () => {
    let reply: unknown = {
      data: [
        { cwd: WORKSPACE, skills: [], errors: [{ path: '/skills/a/SKILL.md', message: 'EACCES' }] }
      ]
    }
    const listCalls: { forceReload?: boolean }[] = []
    const report = new CodexSkillReport({
      connection: {
        request: async (_method, params) => {
          listCalls.push({ forceReload: readForceReload(params) })
          return reply
        }
      },
      cwd: WORKSPACE,
      sessionId: 's-incomplete',
      isCurrent: () => true,
      publish: () => {}
    })

    // Incomplete startup reply remains pending and forces reload on later demand.
    await report.refresh()
    expect(report.read()).toBeUndefined()
    expect(report.isPending()).toBe(true)
    expect(report.isStale()).toBe(true)

    reply = skillsReply(WORKSPACE, [
      { name: 'keep-skill', path: '/skills/keep/SKILL.md' },
      { name: 'broken-skill', path: '/skills/broken/SKILL.md' }
    ])
    await report.ensureFresh()
    expect(listCalls).toEqual([{ forceReload: undefined }, { forceReload: true }])
    expect(report.isPending()).toBe(false)
    expect(report.hasSkillPath('/skills/broken/SKILL.md')).toBe(true)

    // Populated report retains prior rows and fails closed when forced reload reports errors.
    report.markStale()
    reply = {
      data: [
        {
          cwd: WORKSPACE,
          skills: [{ name: 'keep-skill', path: '/skills/keep/SKILL.md', enabled: true }],
          errors: [{ path: '/skills/broken/SKILL.md', message: 'EACCES' }]
        }
      ]
    }
    await report.ensureFresh()
    expect(report.read()?.some((c) => c.name === 'broken-skill')).toBe(true)
    expect(report.isPending()).toBe(true)
    expect(report.hasSkillPath('/skills/keep/SKILL.md')).toBe(false)

    // Once readable again without a new skills/changed event, next demand settles cleanly (including empty list).
    reply = skillsReply(WORKSPACE, [])
    await report.ensureFresh()
    expect(listCalls).toHaveLength(4)
    expect(report.isPending()).toBe(false)
    expect(report.read()?.some((c) => c.kind === 'skill')).toBe(false)
  })

  it('skips publishing superseded skill list replies invalidated mid-request', async () => {
    let reply: unknown = skillsReply(WORKSPACE, [
      { name: 'initial-skill', path: '/skills/initial/SKILL.md' }
    ])
    let deferNext = false
    let pending!: { promise: Promise<unknown>; resolve: (value: unknown) => void }
    let publishCount = 0
    const report = new CodexSkillReport({
      connection: {
        request: async () => {
          if (deferNext) {
            deferNext = false
            let resolve: (value: unknown) => void = () => {}
            const promise = new Promise<unknown>((r) => {
              resolve = r
            })
            pending = { promise, resolve }
            return promise
          }
          return reply
        }
      },
      cwd: WORKSPACE,
      sessionId: 's-superseded',
      isCurrent: () => true,
      publish: () => {
        publishCount += 1
      }
    })
    await report.refresh()
    expect(report.read()?.some((c) => c.name === 'initial-skill')).toBe(true)
    const baselinePublishes = publishCount

    // Invalidate mid-request: the in-flight reply belongs to a superseded generation.
    report.markStale()
    deferNext = true
    const inFlight = report.refresh(true)
    await Promise.resolve()
    report.markStale()

    reply = skillsReply(WORKSPACE, [
      { name: 'superseded-skill', path: '/skills/superseded/SKILL.md' }
    ])
    pending.resolve(reply)
    await inFlight
    expect(report.read()?.some((c) => c.name === 'initial-skill')).toBe(true)
    expect(report.read()?.some((c) => c.name === 'superseded-skill')).toBe(false)
    expect(publishCount).toBe(baselinePublishes)
    expect(report.isStale()).toBe(true)
    expect(report.isPending()).toBe(true)
    expect(report.hasSkillPath('/skills/superseded/SKILL.md')).toBe(false)
    expect(report.hasSkillPath('/skills/initial/SKILL.md')).toBe(false)

    reply = skillsReply(WORKSPACE, [{ name: 'current-skill', path: '/skills/current/SKILL.md' }])
    await report.ensureFresh()
    expect(report.read()?.some((c) => c.name === 'current-skill')).toBe(true)
    expect(publishCount).toBe(baselinePublishes + 1)
    expect(report.isStale()).toBe(false)
    expect(report.isPending()).toBe(false)
    expect(report.hasSkillPath('/skills/current/SKILL.md')).toBe(true)
  })

  it('immediately marks a paused shared lease stale on skills/changed without waiting for resumeReading', async () => {
    let physicalHandlers: CodexAppServerConnectionHandlers = {}
    const pool = new CodexSharedServerPool(
      async (_launch, handlers = {}) => {
        physicalHandlers = handlers
        let closed = false
        return {
          pid: 45_000,
          get closed() {
            return closed
          },
          closeResult: { root: 'exited', tree: 'exited' },
          request: async (method, params, options) => {
            const answer =
              method === 'initialize'
                ? { userAgent: 'stub-codex' }
                : method === 'skills/list'
                  ? skillsReply(readFirstCwd(params) ?? WORKSPACE, [
                      { name: 'paused-skill', path: '/skills/paused/SKILL.md' }
                    ])
                  : {}
            options?.onReply?.(answer)
            return answer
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

    const lease = await pool.open(
      {
        command: 'codex',
        args: ['app-server'],
        cwd: WORKSPACE,
        env: { CODEX_HOME: '/tmp/codex-home' }
      },
      {},
      { codexVersion: 'codex-cli 0.167.0', sessionId: 's-paused-lease', skillRoots: [] }
    )
    let staleNotified = 0
    const report = new CodexSkillReport({
      connection: lease,
      cwd: WORKSPACE,
      sessionId: 's-paused-lease',
      isCurrent: () => true,
      publish: () => {},
      notifyStale: () => {
        staleNotified += 1
      }
    })
    try {
      await report.refresh()
      expect(lease.pauseReading).toBeDefined()
      lease.pauseReading?.()
      physicalHandlers.onNotification?.('skills/changed', {})
      expect(report.isStale()).toBe(true)
      expect(report.isPending()).toBe(true)
      expect(staleNotified).toBe(1)
    } finally {
      await lease.close()
    }
  })
})
