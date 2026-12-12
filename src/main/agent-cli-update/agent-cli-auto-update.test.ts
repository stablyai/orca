import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { Store } from '../persistence/loading-store/store'
import { createAgentCliAutoUpdate } from './agent-cli-auto-update'
import {
  readAgentCliAutoUpdateAttempt,
  recordAgentCliAutoUpdateAttempt
} from './agent-cli-auto-update-attempts'
import * as attempts from './agent-cli-auto-update-attempts'
import { runAgentCliUpdate } from './agent-cli-update-service'

const { find, eligible, refresh, policy, pin, run } = vi.hoisted(() => ({
  find: vi.fn(),
  eligible: vi.fn(),
  refresh: vi.fn(),
  policy: vi.fn(),
  pin: vi.fn(),
  run: vi.fn()
}))
let root: string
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
  const runner = createAgentCliAutoUpdate(
    { getSettings: () => settings, updateSettingsAndFlush: flush },
    busy,
    changed
  )
  return { runner, changed, busy, settings, flush }
}
beforeEach(async () => {
  vi.resetAllMocks()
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
