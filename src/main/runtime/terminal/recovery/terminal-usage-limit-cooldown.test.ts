import { describe, expect, it, vi } from 'vitest'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'
import type { AccountCooldowns } from '../../../../shared/settings/host-owned-settings'
import { DEFAULT_ACCOUNT_COOLDOWN_MS } from '../../../../shared/settings/account-fallback-cooldowns'
import { createClaudeAutomaticTerminalAdapter } from '../../session-lifecycle/projection/automatic-terminal-adapters'
import { createCodexAutomaticTerminalAdapter } from '../../session-lifecycle/projection/codex-automatic-terminal-adapter'
import { makeMockRuntime, makePty, NOW } from './terminal-usage-limit.test-fixture'
import { offHostLimitRecorder, type CooldownStore } from './terminal-usage-limit-cooldown'

type TestSettings = {
  accountCooldowns?: AccountCooldowns
  accountFallbackCooldowns?: AccountCooldowns
}

const makeStore = (initial: TestSettings = {}) => {
  let settings = initial
  const store: CooldownStore = {
    getSettings: () => settings,
    updateSettings: (patch) => {
      settings = { ...settings, ...patch }
    }
  }
  return { store, settings: () => settings }
}

// A guessed reset for a turn that ended at NOW - 1000.
const guessedResetAt = NOW - 1000 + DEFAULT_ACCOUNT_COOLDOWN_MS

describe('offHostLimitRecorder recovery guard', () => {
  it('does not write a guessed hold when the account recovered since the guessed limit', () => {
    const { store, settings } = makeStore()
    const hasRecoveredAfter = vi.fn(() => true)
    offHostLimitRecorder(() => store, 'claude', hasRecoveredAfter)(
      'acc-a',
      guessedResetAt,
      NOW,
      undefined,
      true
    )
    expect(settings()).toEqual({})
    expect(hasRecoveredAfter).toHaveBeenCalledWith('acc-a', NOW - 1000)
  })

  it('checks the system-default key for a null terminal account', () => {
    const { store, settings } = makeStore()
    const hasRecoveredAfter = vi.fn(() => true)
    offHostLimitRecorder(() => store, 'codex', hasRecoveredAfter)(
      null,
      guessedResetAt,
      NOW,
      undefined,
      true
    )
    expect(settings()).toEqual({})
    expect(hasRecoveredAfter).toHaveBeenCalledWith(HOST_SYSTEM_DEFAULT_USAGE_IDS.codex, NOW - 1000)
  })

  it('writes a guessed fallback hold when the account has not recovered', () => {
    const { store, settings } = makeStore()
    offHostLimitRecorder(
      () => store,
      'claude',
      () => false
    )('acc-a', guessedResetAt, NOW, undefined, true)
    expect(settings().accountCooldowns?.claude).toEqual({ 'acc-a': guessedResetAt })
    expect(settings().accountFallbackCooldowns?.claude).toEqual({ 'acc-a': guessedResetAt })
  })

  it('records an explicit provider reset even after recovery, without consulting the predicate', () => {
    const { store, settings } = makeStore()
    const hasRecoveredAfter = vi.fn(() => true)
    const explicitResetAt = NOW + 3600_000
    offHostLimitRecorder(() => store, 'claude', hasRecoveredAfter)('acc-a', explicitResetAt, NOW)
    expect(hasRecoveredAfter).not.toHaveBeenCalled()
    expect(settings().accountCooldowns?.claude).toEqual({ 'acc-a': explicitResetAt })
    expect(settings().accountFallbackCooldowns?.claude).toEqual({})
  })

  it('never suppresses an Antigravity hold', () => {
    const { store, settings } = makeStore()
    const hasRecoveredAfter = vi.fn(() => true)
    offHostLimitRecorder(() => store, 'antigravity', hasRecoveredAfter)(
      'agy-a',
      guessedResetAt,
      NOW,
      undefined,
      true
    )
    expect(hasRecoveredAfter).not.toHaveBeenCalled()
    expect(settings().accountCooldowns?.antigravity).toEqual({ 'agy-a:all': guessedResetAt })
  })

  it('wires the predicate through the Claude and Codex terminal adapters', () => {
    const claudeStore = makeStore()
    const claude = createClaudeAutomaticTerminalAdapter(
      makeMockRuntime(makePty(), { store: () => claudeStore.store }),
      undefined,
      () => true
    )
    claude.noteOffHostLimit?.('acc-a', guessedResetAt, NOW, undefined, true)
    expect(claudeStore.settings()).toEqual({})

    const codexStore = makeStore()
    const codex = createCodexAutomaticTerminalAdapter(
      {
        ...makeMockRuntime(makePty('pty-codex')),
        store: () => codexStore.store,
        codexPaneAccount: () => null
      },
      () => true
    )
    codex.noteOffHostLimit?.('codex-a', guessedResetAt, NOW, undefined, true)
    expect(codexStore.settings()).toEqual({})
  })
})
