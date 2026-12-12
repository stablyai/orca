import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRexLaunchPlan } from './rex-launch-plan'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import { createRexLaunchPayloadFactory } from './rex-launch-worker'

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
  'Rex launch environment',
  () => {
    afterEach(() => vi.unstubAllEnvs())
    it('scrubs inherited pane identity and capabilities while preserving explicit launch configuration', () => {
      vi.stubEnv('ORCA_PANE_KEY', 'old-pane')
      vi.stubEnv('ORCA_TAB_ID', 'old-tab')
      vi.stubEnv('OSC7577_TOKEN', 'old-capability')
      vi.stubEnv('REX_TEST_CAPABILITY', 'old-server')
      vi.stubEnv('NODE_ENV', 'production')
      vi.stubEnv('UID', '123')
      vi.stubEnv('ORCA_HISTFILE', '/old-history')
      vi.stubEnv('REX_TEST_DELETE', undefined)
      vi.stubEnv('TEST_DELETE', 'inherited')
      const result = createRexLaunchPlan(
        {
          cols: 80,
          rows: 24,
          shellOverride: '/bin/bash',
          terminalShellArgs: ['--noprofile', '--norc', '-i'],
          env: {
            ORCA_PANE_KEY: 'new-pane',
            CLAUDE_CONFIG_DIR: '/fixture/claude',
            CODEX_HOME: '/fixture/codex'
          },
          envToDelete: ['TEST_DELETE']
        },
        '/tmp'
      )
      expect(result.argv).toEqual(['/bin/bash', '--noprofile', '--norc', '-i'])
      expect(result.env.ORCA_PANE_KEY).toBe('new-pane')
      expect(result.env.CLAUDE_CONFIG_DIR).toBe('/fixture/claude')
      expect(result.env.CODEX_HOME).toBe('/fixture/codex')
      for (const key of [
        'ORCA_TAB_ID',
        'OSC7577_TOKEN',
        'REX_TEST_CAPABILITY',
        'UID',
        'NODE_ENV',
        'ORCA_HISTFILE',
        'TEST_DELETE'
      ]) {
        expect(result.env[key]).toBeUndefined()
      }
    })
    it('honors explicit Bash arguments without silently losing required wrappers', () => {
      vi.stubEnv('ORCA_CODEX_ISOLATE', undefined)
      const opts = { cols: 80, rows: 24, shellOverride: '/bin/bash' }
      const plan = createRexLaunchPlan({ ...opts, terminalShellArgs: ['--norc', '-i'] }, '/tmp')
      expect(plan.argv).toEqual(['/bin/bash', '--norc', '-i'])
      expect(plan.env.ORCA_SHELL_FEATURES).toBeUndefined()
      expect(() =>
        createRexLaunchPlan(
          {
            ...opts,
            terminalShellArgs: ['--norc', '-i'],
            env: { ORCA_CODEX_HOME: '/fixture/codex' }
          },
          '/tmp'
        )
      ).toThrow('conflict with required startup wrappers')
    })
    it.skipIf(process.platform !== 'darwin')(
      'preserves a pane zsh configuration directory behind the wrapper',
      async () => {
        const directory = await mkdtemp(join(tmpdir(), 'rex-zdotdir-test-'))
        try {
          const ambient = join(directory, 'ambient')
          const explicit = join(directory, 'explicit')
          await mkdir(ambient)
          await mkdir(explicit)
          await writeFile(join(ambient, '.zshrc'), '# ambient')
          await writeFile(join(explicit, '.zshrc'), '# pane')
          vi.stubEnv('ZDOTDIR', ambient)
          vi.stubEnv('ORCA_USER_DATA_PATH', directory)
          const opts = {
            cols: 80,
            rows: 24,
            shellOverride: '/bin/zsh',
            env: { ZDOTDIR: explicit, ORCA_HISTFILE: join(directory, 'history') }
          }
          for (const terminalShellArgs of [
            [],
            ['-i'],
            ['-l'],
            ['-il'],
            ['-li'],
            ['--login', '--interactive']
          ]) {
            const configured = createRexLaunchPlan({ ...opts, terminalShellArgs }, directory)
            expect(configured.argv).toEqual(['/bin/zsh', ...terminalShellArgs])
            expect(configured.env.ORCA_ORIG_ZDOTDIR).toBe(explicit)
            expect(configured.env.ORCA_SHELL_FEATURES).toContain('history')
          }
          expect(() =>
            createRexLaunchPlan({ ...opts, terminalShellArgs: ['-f'] }, directory)
          ).toThrow('conflict with required startup wrappers')
          const plan = createRexLaunchPlan(opts, directory)
          expect(plan.env.ORCA_ORIG_ZDOTDIR).toBe(explicit)
          expect(plan.env.ZDOTDIR).not.toBe(explicit)
          expect(plan.env.ZDOTDIR).toMatch(/\/zsh$/)
          expect(() =>
            createRexLaunchPlan({ ...opts, envToDelete: ['ZDOTDIR'] }, directory)
          ).toThrow('wrapper conflicts')
          expect(() =>
            createRexLaunchPlan({ ...opts, envToDelete: ['ORCA_ORIG_ZDOTDIR'] }, directory)
          ).toThrow('wrapper conflicts')
        } finally {
          await rm(directory, { recursive: true, force: true })
        }
      }
    )
    it('reuses only an idle matching planner and isolates concurrent launch cancellation', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'rex-planner-test-'))
      try {
        const entry = join(directory, 'planner.cjs')
        await writeFile(
          entry,
          `const { parentPort, workerData, threadId } = require('node:worker_threads')
          parentPort.on('message', ({ id, opts }) => {
            parentPort.postMessage({ id, ok: true, payload: Buffer.from(JSON.stringify({
              threadId, profile: workerData, ambient: process.env.QUALITY_FIXTURE_AMBIENT,
              explicit: opts.env?.QUALITY_FIXTURE_EXPLICIT
            })) })
          })`
        )
        const profileA = join(directory, 'a')
        const profileB = join(directory, 'b')
        const a = createRexLaunchPayloadFactory(entry, profileA)
        const b = createRexLaunchPayloadFactory(entry, profileB)
        async function plan(
          factory: typeof a,
          value: string,
          signal?: AbortSignal
        ): Promise<{ threadId: number; profile: string; ambient: string; explicit: string }> {
          const bytes = await factory(
            { cols: 80, rows: 24, env: { QUALITY_FIXTURE_EXPLICIT: value }, signal },
            directory
          )
          try {
            return JSON.parse(bytes.toString())
          } finally {
            bytes.fill(0)
          }
        }
        vi.stubEnv('QUALITY_FIXTURE_AMBIENT', 'first')
        const first = await plan(a, 'one')
        const second = await plan(a, 'two')
        expect(second).toEqual({ ...first, explicit: 'two' })
        vi.stubEnv('QUALITY_FIXTURE_AMBIENT', 'second')
        const changed = await plan(a, 'three')
        expect(changed).toMatchObject({ profile: profileA, ambient: 'second', explicit: 'three' })
        expect(changed.threadId).not.toBe(first.threadId)
        const other = await plan(b, 'four')
        expect(other.profile).toBe(profileB)
        const parallel = await Promise.all([plan(b, 'five'), plan(b, 'six')])
        expect(parallel.map((item) => item.explicit)).toEqual(['five', 'six'])
        expect(parallel[0].threadId).not.toBe(parallel[1].threadId)
        const controller = new AbortController()
        const cancelled = plan(b, 'cancelled', controller.signal)
        const independent = plan(b, 'independent')
        controller.abort()
        await expect(cancelled).rejects.toThrow('client_disconnected')
        expect((await independent).explicit).toBe('independent')
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    })
    it('waits for cached planner retirement before dispatching its next request', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'rex-planner-retiring-'))
      const entry = join(directory, 'planner.cjs')
      try {
        await writeFile(
          entry,
          `const {parentPort}=require('node:worker_threads');parentPort.on('message',({id})=>parentPort.postMessage({id,ok:true,payload:Buffer.from('ok')}))`
        )
        const factory = createRexLaunchPayloadFactory(entry, directory)
        ;(await factory({ cols: 80, rows: 24 }, directory)).fill(0)
        const gate = Promise.withResolvers<void>()
        const retired = vi
          .spyOn(WorkerThreadRequestQueue.prototype, 'retired')
          .mockReturnValueOnce(gate.promise)
        const dispatch = vi.spyOn(WorkerThreadRequestQueue.prototype, 'dispatch')
        try {
          const next = factory({ cols: 80, rows: 24 }, directory)
          await vi.waitFor(() => expect(retired).toHaveBeenCalled())
          expect(dispatch).not.toHaveBeenCalled()
          gate.resolve()
          expect((await next).toString()).toBe('ok')
          expect(dispatch).toHaveBeenCalledOnce()
        } finally {
          gate.resolve()
          retired.mockRestore()
          dispatch.mockRestore()
        }
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    })
    it('keeps worker exception contents private and recovers after the worker exits', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'rex-planner-fault-'))
      try {
        const entry = join(directory, 'planner.cjs')
        await writeFile(
          entry,
          `const { parentPort, threadId } = require('node:worker_threads')
          parentPort.on('message', ({ id, opts }) => {
            if (opts.env?.QUALITY_FIXTURE_CRASH === 'yes') {
              throw new Error('synthetic-private-worker-error')
            }
            parentPort.postMessage({ id, ok: true, payload: Buffer.from(String(threadId)) })
          })`
        )
        const factory = createRexLaunchPayloadFactory(entry, directory)
        const first = await factory({ cols: 80, rows: 24 }, directory)
        const error = await factory(
          { cols: 80, rows: 24, env: { QUALITY_FIXTURE_CRASH: 'yes' } },
          directory
        ).catch((failure: unknown) => failure)
        expect(error).toBeInstanceOf(Error)
        expect(error).toMatchObject({ message: 'Rex launch planner worker failed' })
        expect(error).not.toHaveProperty('cause')
        const next = await factory({ cols: 80, rows: 24 }, directory)
        expect(next.toString()).not.toBe(first.toString())
        first.fill(0)
        next.fill(0)
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    })
    it('refuses caller overrides of server capabilities before preparing launch', () => {
      expect(() =>
        createRexLaunchPlan({ cols: 80, rows: 24, env: { OSC7577_TOKEN: 'override' } }, '/tmp')
      ).toThrow('Unsupported')
    })
  }
)
