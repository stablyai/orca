import { expect, it, vi } from 'vitest'
import { createPtyShellLaunchPlan } from '../daemon/pty-subprocess/shell-launch-plan'
import { createLocalPtyLaunchPlan } from '../providers/local-pty/local-pty-launch-plan'
import { finalizeWindowsLocalPtySpawnEnvironment } from '../providers/local-pty/local-pty-windows-spawn-environment'
import {
  getSelectedCodexAccountIdForTarget,
  pruneInvalidCodexRuntimeSelection,
  setSelectedCodexAccountIdForTarget
} from './account-management/runtime-selection'
import {
  CodexResetCreditLedger,
  resetAccountScopeKey,
  resetScopeKey
} from './reset-credits/codex-reset-credit-ledger'

const target = { runtime: 'wsl', wslDistro: 'ubuntu' } as const
const selection = { host: 'windows', wsl: { Ubuntu: 'a' } }
const settings = { activeCodexManagedAccountIdsByRuntime: selection }

it('uses the chosen account only within the same WSL distro', () => {
  expect(getSelectedCodexAccountIdForTarget(settings)).toBe('windows')
  expect(
    getSelectedCodexAccountIdForTarget(settings, { ...target, wslDistro: 'Debian' })
  ).toBeNull()
  expect(getSelectedCodexAccountIdForTarget(settings, target)).toBe('a')
})

it('keeps conflicting choices until an explicit switch', () => {
  const saved = { host: null, wsl: { Ubuntu: 'a', ubuntu: 'b' } }
  const accounts = ['a', 'b'].map((id, i) => ({
    id,
    email: 'a@example.invalid',
    managedHomeRuntime: 'wsl' as const,
    wslDistro: i ? 'ubuntu' : 'Ubuntu',
    managedHomePath: '',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }))
  const listed = pruneInvalidCodexRuntimeSelection(saved, accounts)
  expect(listed).toEqual(saved)
  const read = (wslDistro: string) =>
    getSelectedCodexAccountIdForTarget(
      { activeCodexManagedAccountIdsByRuntime: listed },
      { ...target, wslDistro }
    )
  expect([read('Ubuntu'), read('ubuntu'), read('UBUNTU')]).toEqual(['a', 'b', null])
  const original = { ...target, wslDistro: 'Ubuntu' }
  expect(
    setSelectedCodexAccountIdForTarget(listed, 'a', original, undefined, 'registration')
  ).toEqual(saved)
  expect(
    setSelectedCodexAccountIdForTarget(listed, 'c', original, 'person', 'registration').wsl
  ).toEqual({ Ubuntu: 'c', ubuntu: 'b' })
  expect(setSelectedCodexAccountIdForTarget(listed, 'a', original).wsl).toEqual({
    Ubuntu: 'a',
    ubuntu: 'a'
  })
})

it.each(['daemon', 'local'])(
  'preserves the case-sensitive guest home only in the matching distro (%s)',
  (mode) => {
    const platform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      const launch = (distro: string) => {
        const spawn = { cols: 80, rows: 24, cwd: `\\\\wsl$\\${distro}\\home` }
        const env = { CODEX_HOME: '\\\\wsl.localhost\\Ubuntu\\home\\Dev' }
        if (mode === 'daemon') {
          createPtyShellLaunchPlan({ ...spawn, sessionId: 'test' }, env)
        } else {
          const plan = createLocalPtyLaunchPlan(spawn, () => ({}))
          if (!('shellPath' in plan)) {
            throw new Error('Unexpected deferred WSL plan')
          }
          finalizeWindowsLocalPtySpawnEnvironment({ spawn, plan, env })
        }
        return env.CODEX_HOME
      }
      expect(launch('Debian')).toBeUndefined()
      expect(launch('ubuntu')).toBe('/home/Dev')
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
    }
  }
)

it('reuses a pending credit after reload under another spelling', () => {
  const scope = { target, accountId: 'a', accountRevision: 1, offerRevision: 'v1:test' }
  const ledger = new CodexResetCreditLedger({
    getCodexResetCreditAttemptLedger: () => ({
      version: 1,
      attempts: [
        {
          state: 'providerPending',
          idempotencyKey: 'existing',
          expectedScope: { ...scope, target: { ...target, wslDistro: 'Ubuntu' } }
        }
      ]
    }),
    replaceCodexResetCreditAttemptLedgerAndFlush: vi.fn()
  })
  expect(ledger.hasPendingForTarget(target)).toBe(true)
  expect(ledger.getUnresolvedKey(resetAccountScopeKey(scope))).toBe('existing')
  expect(ledger.findAttemptFor('new', resetScopeKey(scope), 'other')?.idempotencyKey).toBe(
    'existing'
  )
})
