import { onAgentCliUpdateFinished } from './agent-cli-update-events'
import type * as FsPromises from 'node:fs/promises'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, beforeEach, afterEach, expect, it, vi } from 'vitest'
import * as durable from '../../shared/secure-storage/secure-file-async-write'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { Store } from '../persistence/loading-store/store'
import { createAgentCliAutoUpdate } from './agent-cli-auto-update'
import {
  readAgentCliAutoUpdateAttempt,
  recordAgentCliAutoUpdateAttempt
} from './agent-cli-auto-update-attempts'
import * as attempts from './agent-cli-auto-update-attempts'
import { runAgentCliUpdater } from './agent-cli-updater-process'
import { runAgentCliUpdate } from './agent-cli-update-service'

const { find, eligible, refresh, policy, pin, run } = vi.hoisted(() => ({
  find: vi.fn(),
  eligible: vi.fn(),
  refresh: vi.fn(),
  policy: vi.fn(),
  pin: vi.fn(),
  run: vi.fn()
}))
const receiptRead = vi.hoisted(() => vi.fn<() => void>())
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof readFile>) => {
      if (String(args[0]).endsWith('agent-cli-auto-update-receipts.json')) {
        receiptRead()
      }
      return fs.readFile(...args)
    }
  }
})
let root: string
let mode: 'member' | 'off' | 'auto' | 'remind' | 'pending'
let generation = 0
let invalidate: (() => void) | undefined
vi.mock('../orca-profiles/profile-storage-paths', () => ({ getProfileUserDataPath: () => root }))
vi.mock('./agent-cli-update-service', () => ({ runAgentCliUpdate: run }))
vi.mock('./agent-cli-own-install', () => ({ findOwnAgentCli: find }))
vi.mock('./agent-cli-auto-update-admission', () => ({ isAgentCliAutoUpdateEligible: eligible }))
vi.mock('../runtime/agent-session/environment/structured-agent-shell-environment', () => ({
  hostShellEnvironment: async () => ({ SHELL: 'login' })
}))
vi.mock('../claude/managed-runtime/claude-managed-runtime', () => ({
  CLAUDE_MANAGED_RUNTIME: { pinWithFreshness: pin },
  claudeUpdateChannel: async () => 'stable'
}))
vi.mock('../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  getActiveAgentCliPolicy: () => mode,
  captureAgentCliPolicy: () => generation,
  onTeamCapabilitiesInvalidated: (listener: () => void) => {
    invalidate = listener
    return () => {
      invalidate = undefined
    }
  },
  getActivePolicyRefreshState: refresh,
  getActiveTeamCapabilities: policy,
  isActiveManagedAuthBlocked: () => false
}))

const cli = {
  program: '/bin/claude',
  realPath: '/versions/1.0.0',
  env: {},
  command: 'claude',
  version: { prefixArgs: [], env: {} }
}
const install = { program: cli.program, channel: 'stable' } as const
const targetVersion = '2.0.0'
function setup() {
  let settings = getDefaultSettings('/home/user')
  settings.agentCliUpdateMode = 'auto'
  const flush = vi.fn<Store['updateSettingsAndFlush']>(async (patch, options) => {
    if (options?.shouldUpdate?.(settings)) {
      settings = { ...settings, ...patch }
    }
    return settings
  })
  const busy = vi.fn(() => false)
  const changed = vi.fn()
  const store = { getSettings: () => settings, updateSettingsAndFlush: flush }
  const runner = createAgentCliAutoUpdate(store, busy, changed)
  return { runner, changed, busy, settings, flush }
}
beforeEach(async () => {
  vi.resetAllMocks()
  mode = 'member'
  vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'main')
  vi.useFakeTimers({ toFake: ['Date'], now: 1000 })
  root = await mkdtemp(join(tmpdir(), 'auto-cli-'))
  find.mockResolvedValue(cli)
  eligible.mockResolvedValue(true)
  pin.mockReturnValue({ fresh: true, value: { version: targetVersion } })
  vi.mocked(runAgentCliUpdate).mockImplementation(async (_agent, _settings, auto) => {
    if (!auto || !(await auto.admit(cli, '1.0.0'))) {
      return { ok: false, output: 'deferred' }
    }
    auto.onStart()
    return { ok: false, output: "Couldn't verify update" }
  })
})
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})
it('does no discovery for disabled, backend, unresolved, constrained, stale or busy hosts', async () => {
  const { runner, settings, busy } = setup()
  settings.agentCliUpdateMode = 'remind'
  await runner.evaluate()
  settings.agentCliUpdateMode = 'auto'
  vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'backend')
  await runner.evaluate()
  vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'main')
  refresh.mockReturnValueOnce('member')
  await runner.evaluate()
  refresh.mockReturnValue('governed')
  policy.mockReturnValueOnce({ teamPolicy: { updateDelayDays: 3 } })
  await runner.evaluate()
  pin.mockReturnValueOnce({ fresh: false, value: { version: targetVersion } })
  await runner.evaluate()
  busy.mockReturnValueOnce(true)
  await runner.evaluate()
  expect(find).not.toHaveBeenCalled()
})

it.skipIf(process.platform === 'win32')(
  'allows local users, records verification failure once and enforces cooldown',
  async () => {
    const { runner, changed } = setup()
    await runner.evaluate()
    expect(eligible).toHaveBeenCalledWith(expect.objectContaining({ userEnv: { SHELL: 'login' } }))
    expect(changed).toHaveBeenLastCalledWith({
      agent: 'claude',
      status: 'failed',
      requestId: (await runner.receipts()).receipts[0].requestId,
      targetVersion,
      detail: "Couldn't verify update"
    })
    expect(await readAgentCliAutoUpdateAttempt(install)).toMatchObject({ outcome: 'failed' })
    await runner.evaluate()
    pin.mockReturnValue({ fresh: true, value: { version: '2.0.1' } })
    await runner.evaluate()
    expect(changed).toHaveBeenCalledTimes(2)
    vi.setSystemTime(86401000)
    await runner.evaluate()
    expect(changed).toHaveBeenCalledTimes(4)
  }
)
it.skipIf(process.platform === 'win32')(
  'reconciles interrupted mutations without a fresh offer',
  async () => {
    await recordAgentCliAutoUpdateAttempt(install, {
      highestTargetVersion: targetVersion,
      attemptedAt: 500,
      outcome: 'pending',
      noticeShown: false
    })
    pin.mockReturnValue(undefined)
    await setup().runner.evaluate()
    expect(await readAgentCliAutoUpdateAttempt(install)).toMatchObject({ outcome: 'failed' })
  }
)
it.skipIf(process.platform === 'win32')('revokes queued admission on opt-out', async () => {
  const { runner, settings, changed } = setup()
  let aborted = false
  let admitted: boolean | undefined
  vi.mocked(runAgentCliUpdate).mockImplementation(async (_agent, _settings, auto) => {
    settings.agentCliUpdateMode = 'off'
    runner.cancel()
    aborted = auto?.signal.aborted === true
    admitted = await auto?.admit(cli, '1.0.0')
    return { ok: false, output: 'deferred' }
  })
  await runner.evaluate()
  expect((await runner.receipts()).receipts).toEqual([])
  expect(aborted).toBe(true)
  expect(admitted).toBe(false)
  expect(changed).not.toHaveBeenCalled()
  expect(await readAgentCliAutoUpdateAttempt(install)).toBeUndefined()
})
it.skipIf(process.platform === 'win32')(
  'awards only one durable prompt claim to competing windows',
  async () => {
    const { runner, settings, flush } = setup()
    delete settings.agentCliUpdateMode
    const claims = await Promise.all([runner.claimPrompt(), runner.claimPrompt()])
    expect(claims.filter((result) => result.claimed)).toHaveLength(1)
    expect(flush).toHaveBeenCalledWith(
      { agentCliAutoUpdatePromptSeen: true },
      expect.objectContaining({ notifyListeners: true })
    )
    expect(await runner.claimPrompt()).toEqual({ claimed: false })
  }
)

it.skipIf(process.platform === 'win32')('finishes a started mutation after opt-out', async () => {
  const { runner, settings, changed } = setup()
  vi.mocked(runAgentCliUpdate).mockImplementation(async (_agent, _settings, auto) => {
    if (!auto || !(await auto.admit(cli, '1.0.0'))) {
      return { ok: false, output: 'deferred' }
    }
    auto.onStart()
    settings.agentCliUpdateMode = 'off'
    runner.cancel()
    return { ok: true }
  })
  await runner.evaluate()
  expect(changed).toHaveBeenLastCalledWith({ agent: 'claude', targetVersion, status: 'succeeded' })
  expect(await readAgentCliAutoUpdateAttempt(install)).toMatchObject({ outcome: 'succeeded' })
})

it.skipIf(process.platform === 'win32')(
  'retries transient startup reconciliation and memoizes success',
  async () => {
    const { runner } = setup()
    const file = join(root, 'agent-cli-auto-update-attempts.json')
    const reconcile = vi.spyOn(attempts, 'reconcileAgentCliAutoUpdateAttempts')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await writeFile(file, '{')
      await runner.evaluate()
      expect(run).not.toHaveBeenCalled()
      await rm(file)
      await runner.evaluate()
      await runner.evaluate()
      expect(run).toHaveBeenCalledOnce()
      expect(reconcile).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
      reconcile.mockRestore()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'restores prior history when a child starts during reservation and retries the same target',
  async () => {
    const { runner, busy, changed } = setup()
    const prior = { highestTargetVersion: '1.9.0', attemptedAt: 100, noticeShown: false } as const
    await recordAgentCliAutoUpdateAttempt(install, { ...prior, outcome: 'pending' })
    await recordAgentCliAutoUpdateAttempt(install, { ...prior, outcome: 'succeeded' })
    const record = attempts.recordAgentCliAutoUpdateAttempt
    const spy = vi
      .spyOn(attempts, 'recordAgentCliAutoUpdateAttempt')
      .mockImplementationOnce(async (...args) => {
        const reserved = await record(...args)
        busy.mockReturnValue(true)
        return reserved
      })
    try {
      await runner.evaluate()
      expect(changed).not.toHaveBeenCalled()
      expect(await readAgentCliAutoUpdateAttempt(install)).toEqual({
        ...prior,
        outcome: 'succeeded'
      })
      busy.mockReturnValue(false)
      await runner.evaluate()
      expect(changed).toHaveBeenCalledTimes(2)
    } finally {
      spy.mockRestore()
    }
  }
)

describe.skipIf(process.platform === 'win32')('host auto updates', () => {
  const base = { agent: 'claude', targetVersion, requestId: 'first' } as const
  const retry = { ...base, requestId: 'second', retryOfRequestId: 'first' }
  const receipts = () => join(root, 'agent-cli-auto-update-receipts.json')

  it('arms only in Auto, coalesces triggers and publishes scheduled receipts after settlement', async () => {
    vi.useFakeTimers({ now: 1000 })
    const { runner, settings, busy, changed } = setup()
    settings.agentCliUpdateMode = 'off'
    await runner.activate()
    expect(vi.getTimerCount()).toBe(0)
    settings.agentCliUpdateMode = 'remind'
    runner.schedule()
    expect(vi.getTimerCount()).toBe(0)
    settings.agentCliUpdateMode = 'auto'
    runner.schedule()
    runner.schedule()
    expect(vi.getTimerCount()).toBe(1)
    expect(runner.installing()).toBe(false)
    busy.mockReturnValue(true)
    await vi.advanceTimersByTimeAsync(45000)
    expect(find).not.toHaveBeenCalled()
    expect((await runner.receipts()).receipts).toEqual([])
    busy.mockReturnValue(false)
    const settled = Promise.withResolvers<void>()
    const stop = onAgentCliUpdateFinished(() => settled.resolve())
    try {
      await vi.advanceTimersByTimeAsync(3569000)
      expect(run).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(62000)
      await settled.promise
      await vi.advanceTimersByTimeAsync(0)
      const snapshot = await runner.receipts()
      expect(snapshot.receipts).toMatchObject([
        { outcome: 'failed', retryable: true, previousVersion: '1.0.0', failure: 'verification' }
      ])
      expect(snapshot.receipts[0]).not.toHaveProperty('installKey')
      expect(snapshot.token).toBe(runner.token())
      const restarted = setup().runner
      expect(await restarted.receipts()).toEqual(snapshot)
      restarted.dispose()
      expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'failed' }))
      expect(run).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(1)
      mode = 'pending'
      await vi.advanceTimersByTimeAsync(3640000)
      expect(run).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      stop()
      runner.dispose()
    }
  })

  it('withdraws receipt-backed queued work without cancelling a spawned installer', async () => {
    const { runner } = setup()
    let cancelled = false
    vi.mocked(runAgentCliUpdate).mockImplementationOnce(async (_agent, _settings, auto) => {
      runner.cancel()
      cancelled = !!auto?.signal.aborted
      return { ok: false, output: 'deferred' }
    })
    expect((await runner.autoRun(base)).outcome).toBe('deferred')
    expect(cancelled).toBe(true)
    const original = root
    let aborted, busy, published
    const stop = onAgentCliUpdateFinished(() => {
      published = { busy: runner.installing(), token: runner.token() }
    })
    vi.mocked(runAgentCliUpdate).mockImplementationOnce(async (_agent, _settings, auto) => {
      if (!auto || !(await auto.admit(cli, '1.0.0'))) {
        throw new Error('not admitted')
      }
      auto.onStart()
      root = join(original, 'other-profile')
      runner.dispose()
      busy = runner.installing()
      aborted = auto.signal.aborted
      return { ok: true }
    })
    try {
      expect((await runner.autoRun({ ...base, requestId: 'spawned' })).outcome).toBe('succeeded')
      expect(busy).toBe(true)
      expect(aborted).toBe(false)
      expect(runner.installing()).toBe(false)
      expect(published).toEqual({ busy: true, token: runner.token() })
      expect(await readAgentCliAutoUpdateAttempt(install)).toBeUndefined()
      await expect(readFile(receipts())).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      root = original
      stop()
    }
    expect(await readAgentCliAutoUpdateAttempt(install)).toMatchObject({ outcome: 'succeeded' })
    expect(await readFile(receipts(), 'utf8')).toContain('succeeded')
    expect(await readFile(join(root, 'agent-cli-auto-update-details.json'), 'utf8')).toContain(
      'spawned'
    )
  })

  it.each(['off', 'remind', 'pending'] as const)(
    'enforces host %s for planning, retries and invitations',
    async (decision) => {
      const { runner, settings, flush } = setup()
      delete settings.agentCliUpdateMode
      mode = decision
      expect(await runner.claimPrompt()).toEqual({ claimed: false })
      expect(flush).not.toHaveBeenCalled()
      expect(await runner.autoPlan()).toBeNull()
      expect(await runner.autoRun(base)).toMatchObject({ outcome: 'deferred' })
      expect(await runner.autoRun(retry)).toMatchObject({ outcome: 'deferred' })
      expect(find).not.toHaveBeenCalled()
    }
  )

  it('applies explicit Auto over personal Off without changing settings', async () => {
    const { runner, settings } = setup()
    mode = 'auto'
    settings.checkAgentCliUpdates = false
    await runner.evaluate()
    expect(eligible).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({
          checkAgentCliUpdates: true,
          agentCliUpdateMode: 'auto'
        })
      })
    )
    expect(run).toHaveBeenCalledOnce()
    expect(settings.checkAgentCliUpdates).toBe(false)
  })

  it('releases a reserved attempt when spawn reports ENOENT without a PID', async () => {
    const { runner } = setup()
    let failure: unknown
    vi.mocked(runAgentCliUpdate).mockImplementationOnce(async (_agent, _settings, auto) => {
      if (auto && (await auto.admit(cli, '1.0.0'))) {
        try {
          await runAgentCliUpdater({
            program: join(root, 'missing-updater'),
            args: [],
            cwd: root,
            env: {},
            valid: auto.valid,
            onStart: auto.onStart
          })
        } catch (error) {
          failure = error
        }
      }
      return { ok: false, output: 'deferred' }
    })
    expect(await runner.autoRun(base)).toMatchObject({ outcome: 'deferred' })
    expect(failure).toMatchObject({ code: 'ENOENT' })
    expect(await readAgentCliAutoUpdateAttempt(install)).toBeUndefined()
  })

  it('drops a reversed policy during offer and releases the reserved remote attempt before spawn', async () => {
    const { runner } = setup()
    eligible.mockImplementationOnce(() => {
      generation += 2
      return true
    })
    expect(await runner.autoPlan()).toBeNull()
    let admitted, valid, aborted
    vi.mocked(runAgentCliUpdate).mockImplementationOnce(async (_agent, _settings, auto) => {
      admitted = await auto?.admit(cli, '1.0.0')
      generation += 2
      valid = auto?.valid()
      invalidate?.()
      aborted = auto?.signal.aborted
      return { ok: false, output: 'deferred' }
    })
    expect(await runner.autoRun(base)).toMatchObject({ outcome: 'deferred' })
    expect({ admitted, valid, aborted }).toEqual({ admitted: true, valid: false, aborted: true })
    expect(await readAgentCliAutoUpdateAttempt(install)).toBeUndefined()
    runner.dispose()
    expect(invalidate).toBeUndefined()
  })

  function failNextReceiptRead() {
    receiptRead.mockImplementationOnce(() => {
      throw Object.assign(new Error('receipt read failed'), { code: 'EIO' })
    })
  }

  it('retries initial receipt recovery after a read error without another install', async () => {
    const first = setup().runner
    await first.autoRun(base)
    const snapshot = await first.receipts()
    first.dispose()
    const restarted = setup().runner
    failNextReceiptRead()
    await expect(restarted.receipts()).rejects.toThrow('receipt read failed')
    expect(restarted.token()).toBeUndefined()
    expect(await restarted.receipts()).toEqual(snapshot)
    expect(run).toHaveBeenCalledOnce()
  })

  it.each(['ledger', 'receipt'])('retries only the unfinished terminal %s write', async (stage) => {
    vi.useFakeTimers({ now: 1000 })
    const { runner, changed } = setup()
    const finished = vi.fn()
    const stop = onAgentCliUpdateFinished(finished)
    const failed = Promise.withResolvers<void>()
    const write = durable.writeDurableSecureJsonFile
    let blocked = false
    const writes = vi
      .spyOn(durable, 'writeDurableSecureJsonFile')
      .mockImplementation(async (file, value) => {
        const target =
          stage === 'receipt' ? receipts() : join(root, 'agent-cli-auto-update-attempts.json')
        if (!blocked && file === target && JSON.stringify(value).includes('"failed"')) {
          blocked = true
          failed.resolve()
          throw new Error('EIO')
        }
        return write(file, value)
      })
    try {
      const done = runner.evaluate()
      await failed.promise
      await vi.advanceTimersByTimeAsync(0)
      expect(runner.installing()).toBe(true)
      expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'running' }))
      const { requestId } = (await runner.receipts()).receipts[0]
      expect((await runner.autoRun({ ...base, requestId })).outcome).toBe('pending')
      expect(finished).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1000)
      await done
      expect(run).toHaveBeenCalledOnce()
      expect(runner.installing()).toBe(false)
      expect(finished).toHaveBeenCalledExactlyOnceWith('claude')
      expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'failed' }))
      expect((await runner.receipts()).receipts[0]).toMatchObject({
        outcome: 'failed',
        retryable: true
      })
      expect(await readAgentCliAutoUpdateAttempt(install)).toMatchObject({ outcome: 'failed' })
      expect(JSON.parse(await readFile(receipts(), 'utf8'))).toMatchObject([{ outcome: 'failed' }])
      expect(writes.mock.calls.filter(([file]) => file.endsWith('attempts.json'))).toHaveLength(
        stage === 'receipt' ? 2 : 3
      )
    } finally {
      stop()
      writes.mockRestore()
      runner.dispose()
    }
  })

  it.each(['conflict', 'unavailable'])(
    'releases the host after terminal storage is %s',
    async (failure) => {
      vi.useFakeTimers({ now: 1000 })
      const { runner, changed } = setup()
      const finished = vi.fn()
      const stop = onAgentCliUpdateFinished(finished)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const record = attempts.recordAgentCliAutoUpdateAttempt
      const save = attempts.saveReceipt
      let failures = 0
      const first = Promise.withResolvers<void>()
      const ledger = vi
        .spyOn(attempts, 'recordAgentCliAutoUpdateAttempt')
        .mockImplementation(async (...args) => {
          if (failure === 'conflict' && args[1].outcome === 'failed') {
            failures++
            first.resolve()
            return false
          }
          return record(...args)
        })
      const receipt = vi.spyOn(attempts, 'saveReceipt').mockImplementation(async (...args) => {
        if (failure === 'unavailable' && args[0].outcome === 'failed') {
          failures++
          first.resolve()
          throw new Error('EIO')
        }
        return save(...args)
      })
      try {
        const done = runner.evaluate()
        await first.promise
        await vi.advanceTimersByTimeAsync(0)
        if (failure === 'unavailable') {
          await vi.advanceTimersByTimeAsync(6999)
          expect(runner.installing()).toBe(true)
          await vi.advanceTimersByTimeAsync(1)
        }
        await done
        expect(failures).toBe(failure === 'conflict' ? 1 : 4)
        expect(vi.getTimerCount()).toBe(0)
        expect(warn).toHaveBeenCalledOnce()
        expect(finished).not.toHaveBeenCalled()
        expect(changed).toHaveBeenLastCalledWith({ agent: 'claude', status: 'idle' })
        expect(runner.installing()).toBe(false)
        if (failure === 'unavailable') {
          await vi.advanceTimersByTimeAsync(60000)
          receipt.mockImplementation(save).mockClear()
          ledger.mockClear()
          const [snapshot] = await Promise.all([runner.receipts(), runner.receipts()])
          expect(snapshot.receipts[0].outcome).toBe('failed')
          expect(receipt).toHaveBeenCalledOnce()
          expect(ledger).not.toHaveBeenCalled()
          expect(finished).toHaveBeenCalledExactlyOnceWith('claude')
        }
        runner.dispose()
        const restarted = setup().runner
        expect((await restarted.receipts()).receipts[0].outcome).toBe(
          failure === 'conflict' ? 'interrupted' : 'failed'
        )
        await restarted.evaluate()
        expect(run).toHaveBeenCalledOnce()
        restarted.dispose()
      } finally {
        ledger.mockRestore()
        receipt.mockRestore()
        warn.mockRestore()
        stop()
        runner.dispose()
      }
    }
  )

  it('preserves history and request bindings across transient lookup and save failures', async () => {
    const { runner } = setup()
    const failed = await runner.autoRun(base)
    const before = await readFile(receipts(), 'utf8')
    failNextReceiptRead()
    expect(await runner.autoResult(base.requestId)).toBeNull()
    failNextReceiptRead()
    await expect(runner.autoRun({ ...base, targetVersion: '3.0.0' })).rejects.toThrow(
      'receipt read failed'
    )
    failNextReceiptRead()
    await expect(attempts.saveReceipt({ ...failed, requestId: 'other' })).rejects.toThrow(
      'receipt read failed'
    )
    await expect(attempts.saveReceipt({ ...failed, targetVersion: '3.0.0' })).rejects.toThrow(
      /conflict/
    )
    expect(await readFile(receipts(), 'utf8')).toBe(before)
    expect(await runner.autoRun(base)).toEqual(failed)
    expect(run).toHaveBeenCalledOnce()
  })

  it('keeps an interrupted attempt non-retryable after an unreadable recovery and a restart', async () => {
    await attempts.saveReceipt({
      ...base,
      installKey: attempts.installKey(install),
      attemptedAt: 1000,
      outcome: 'pending',
      retryUsed: false
    })
    await recordAgentCliAutoUpdateAttempt(install, {
      highestTargetVersion: targetVersion,
      attemptedAt: 1000,
      outcome: 'pending',
      noticeShown: false
    })
    failNextReceiptRead()
    find.mockResolvedValueOnce({ ...cli, program: '/other/claude' })
    const first = setup().runner
    await expect(first.receipts()).rejects.toThrow('receipt read failed')
    expect((await readAgentCliAutoUpdateAttempt(install))?.outcome).toBe('pending')
    await first.evaluate()
    expect(run).toHaveBeenCalledOnce()
    expect(await first.autoResult(base.requestId)).toMatchObject({ outcome: 'interrupted' })
    const second = setup().runner
    expect(await second.autoRun(retry)).toMatchObject({ outcome: 'manual' })
    expect(await second.autoResult(base.requestId)).toMatchObject({ outcome: 'interrupted' })
    expect(run).toHaveBeenCalledOnce()
  })

  it('commits the receipt around both strict attempt writes', async () => {
    const write = vi.spyOn(durable, 'writeDurableSecureJsonFile')
    try {
      const { runner } = setup()
      await runner.autoRun(base)
      const file = join(root, 'agent-cli-auto-update-attempts.json')
      const key = attempts.installKey(install)
      expect(write.mock.calls.slice(0, 4)).toMatchObject([
        [receipts(), [{ outcome: 'pending' }]],
        [file, { [key]: { outcome: 'pending' } }],
        [file, { [key]: { outcome: 'failed' } }],
        [receipts(), [{ outcome: 'failed' }]]
      ])
    } finally {
      write.mockRestore()
    }
  })

  it('refuses a parent from a different channel or an interrupted attempt', async () => {
    const { runner } = setup()
    const failed = await runner.autoRun(base)
    const other = attempts.installKey({ ...install, channel: 'latest' })
    await writeFile(receipts(), JSON.stringify([{ ...failed, installKey: other }]))
    expect(await runner.autoRun(retry)).toMatchObject({ outcome: 'manual' })
    await writeFile(receipts(), JSON.stringify([{ ...failed, outcome: 'pending' }]))
    const file = join(root, 'agent-cli-auto-update-attempts.json')
    await writeFile(
      file,
      JSON.stringify({
        [attempts.installKey(install)]: {
          highestTargetVersion: targetVersion,
          attemptedAt: 1000,
          outcome: 'pending',
          noticeShown: false
        }
      })
    )
    const restarted = setup().runner
    expect(await restarted.autoRun(base)).toMatchObject({ outcome: 'interrupted' })
    expect(await restarted.autoRun(retry)).toMatchObject({ outcome: 'manual' })
    expect(run).toHaveBeenCalledOnce()
  })

  it.each(['off', 'remind'] as const)(
    'blocks planning, runs and retries for personal %s',
    async (choice) => {
      const { runner, settings } = setup()
      settings.agentCliUpdateMode = choice
      expect(await runner.autoPlan()).toBeNull()
      expect(await runner.autoRun(base)).toMatchObject({ outcome: 'deferred' })
      expect(await runner.autoRun(retry)).toMatchObject({ outcome: 'deferred' })
      expect(find).not.toHaveBeenCalled()
    }
  )

  it('uses host admission and the fresh pin without desktop notifications', async () => {
    const { runner, changed } = setup()
    expect(await runner.autoPlan()).toEqual({ agent: 'claude', targetVersion })
    expect(
      await runner.autoRun({ ...base, requestId: 'wrong', targetVersion: '9.0.0' })
    ).toMatchObject({ outcome: 'deferred' })
    pin.mockReturnValueOnce({ fresh: false })
    expect(await runner.autoRun({ ...base, requestId: 'stale' })).toMatchObject({
      outcome: 'deferred'
    })
    expect(run).not.toHaveBeenCalled()
    expect(await runner.autoRun(base)).toMatchObject({ outcome: 'failed' })
    expect(changed).not.toHaveBeenCalled()
  })

  it('joins by id only, rejects conflicts before replay and defers competing requests', async () => {
    const { runner } = setup()
    const first = runner.autoRun(base)
    const duplicate = runner.autoRun(base)
    await expect(runner.autoRun({ ...base, agent: 'codex' })).rejects.toThrow(/conflict/)
    await runner.evaluate()
    const other = await runner.autoRun(retry)
    expect(other.outcome).toBe('deferred')
    expect(await runner.autoResult('second')).toEqual(other)
    const result = await first
    expect(await duplicate).toEqual(result)
    expect(await runner.autoRun(base)).toEqual(result)
    await expect(runner.autoRun({ ...base, targetVersion: '3.0.0' })).rejects.toThrow(/conflict/)
    await expect(runner.autoRun({ ...base, retryOfRequestId: 'other' })).rejects.toThrow(/conflict/)
    expect(await runner.autoResult('first')).toMatchObject({ retryUsed: false })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('claims one retry before admission and restores the claim on manual takeover', async () => {
    const { runner } = setup()
    await runner.autoRun(base)
    const before = await runner.receipts()
    let pending
    const observations: unknown[] = []
    vi.mocked(runAgentCliUpdate).mockImplementationOnce(async (_agent, _settings, auto) => {
      pending = await runner.receipts()
      observations.push(
        await runner.autoResult('first'),
        await runner.autoResult('second'),
        await readAgentCliAutoUpdateAttempt(install)
      )
      await auto?.admit(cli, '1.0.0')
      observations.push(await readAgentCliAutoUpdateAttempt(install))
      return { ok: true, output: 'manual' }
    })
    expect(await runner.autoRun(retry)).toMatchObject({ outcome: 'deferred' })
    expect(pending).toMatchObject({
      token: expect.not.stringMatching(before.token),
      receipts: [{ retryUsed: true, pendingRetry: true, retryable: false }, { outcome: 'pending' }]
    })
    expect((await runner.receipts()).receipts[0]).toMatchObject({
      retryUsed: false,
      pendingRetry: false,
      retryable: true
    })
    expect(observations).toMatchObject([
      { retryUsed: true },
      { outcome: 'pending', attemptedAt: 1001 },
      { outcome: 'failed', attemptedAt: 1000 },
      { outcome: 'pending', attemptedAt: 1001 }
    ])
    expect(await runner.autoResult('second')).toMatchObject({ outcome: 'deferred' })
    expect(await runner.autoResult('first')).toMatchObject({ retryUsed: false })
    expect(await readAgentCliAutoUpdateAttempt(install)).toMatchObject({
      attemptedAt: 1000,
      outcome: 'failed'
    })
    expect(await runner.autoRun({ ...retry, requestId: 'third' })).toMatchObject({
      outcome: 'failed'
    })
    expect(await runner.autoRun({ ...retry, requestId: 'fourth' })).toMatchObject({
      outcome: 'manual'
    })
    expect(
      await runner.autoRun({ ...retry, requestId: 'chain', retryOfRequestId: 'third' })
    ).toMatchObject({ outcome: 'manual' })
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('repairs only exact terminal matches and leaves result queries read-only', async () => {
    const { runner } = setup()
    const failed = await runner.autoRun(base)
    const pending = { ...failed, outcome: 'pending' }
    const raw = JSON.stringify([pending, { ...pending, requestId: 'missing', attemptedAt: 999 }])
    await writeFile(receipts(), raw)
    const restarted = setup().runner
    expect(await restarted.autoResult('first')).toEqual(failed)
    expect(await restarted.autoResult('missing')).toMatchObject({ outcome: 'interrupted' })
    expect(await readFile(receipts(), 'utf8')).toBe(raw)
    expect(await restarted.autoRun(base)).toEqual(failed)
    expect(JSON.parse(await readFile(receipts(), 'utf8'))).toEqual([
      failed,
      { ...failed, requestId: 'missing', attemptedAt: 999, outcome: 'interrupted' }
    ])
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('fails closed on lost retry history while allowing base runs after corruption', async () => {
    const { runner } = setup()
    await writeFile(receipts(), '{')
    expect(await runner.autoResult('missing')).toBeNull()
    expect(await runner.autoRun(base)).toMatchObject({ outcome: 'failed' })
    await writeFile(
      receipts(),
      JSON.stringify(
        Array.from({ length: 128 }, (_, i) => ({
          ...base,
          requestId: String(i),
          outcome: 'deferred',
          retryUsed: false
        }))
      )
    )
    expect(await runner.autoRun(retry)).toMatchObject({ outcome: 'manual' })
    expect(await runner.autoResult('0')).toBeNull()
    expect(run).toHaveBeenCalledTimes(1)
  })
})
