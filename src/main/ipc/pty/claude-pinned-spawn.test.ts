import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'

const mocks = vi.hoisted(() => ({
  markPinnedClaudePtySpawned: vi.fn(),
  markClaudePtySpawnedOnActiveAccount: vi.fn()
}))

vi.mock('../../claude-accounts/claude-pinned-pty-registry', () => ({
  markPinnedClaudePtySpawned: mocks.markPinnedClaudePtySpawned,
  markClaudePtySpawnedOnActiveAccount: mocks.markClaudePtySpawnedOnActiveAccount
}))

import {
  isFreshClaudeLaunch,
  preparePinnableClaudeAuth,
  markClaudePtySpawnedForAuth,
  withClaudeAuthSpawnEnv,
  claudeAuthEnvToDelete
} from './claude-pinned-spawn'

beforeEach(() => {
  vi.clearAllMocks()
})

function makeAuth(
  overrides: Partial<ClaudeRuntimeAuthPreparation> = {}
): ClaudeRuntimeAuthPreparation {
  return {
    configDir: '/tmp/claude',
    envPatch: {},
    provenance: 'profile:acct-1',
    ...overrides
  }
}

describe('isFreshClaudeLaunch', () => {
  it('recognizes a launch by its command', () => {
    expect(isFreshClaudeLaunch({ preAdoptedStablePane: false, command: 'claude' }, undefined)).toBe(
      true
    )
  })

  it('rejects an adopted stable pane or SSH connection', () => {
    expect(isFreshClaudeLaunch({ preAdoptedStablePane: true, command: 'claude' }, undefined)).toBe(
      false
    )
    expect(
      isFreshClaudeLaunch(
        { preAdoptedStablePane: false, connectionId: 'ssh-1', command: 'claude' },
        undefined
      )
    ).toBe(false)
  })

  it('trusts the launch agent for a pinned launch without a matching command', () => {
    expect(
      isFreshClaudeLaunch({ preAdoptedStablePane: false, launchAgent: 'claude' }, 'acct-1')
    ).toBe(true)
  })

  it('does not trust the launch agent without a pinned account or the trust option', () => {
    expect(
      isFreshClaudeLaunch({ preAdoptedStablePane: false, launchAgent: 'claude' }, undefined)
    ).toBe(false)
  })

  it('trusts the launch agent when options.trustLaunchAgent is set, even without a pinned account', () => {
    expect(
      isFreshClaudeLaunch({ preAdoptedStablePane: false, launchAgent: 'claude' }, undefined, {
        trustLaunchAgent: true
      })
    ).toBe(true)
  })
})

describe('preparePinnableClaudeAuth', () => {
  it('returns null when there is no prepare function and no pinned account', async () => {
    await expect(preparePinnableClaudeAuth(undefined, {}, undefined)).resolves.toBeNull()
  })

  it('throws when a pinned launch has no prepare function', async () => {
    await expect(preparePinnableClaudeAuth(undefined, {}, 'acct-1')).rejects.toThrow(
      'This Orca runtime cannot prepare Claude accounts for pinned launches.'
    )
  })

  it('calls prepare without options when there is no pinned account', async () => {
    const auth = makeAuth()
    const prepare = vi.fn().mockResolvedValue(auth)
    await expect(preparePinnableClaudeAuth(prepare, {}, undefined)).resolves.toBe(auth)
    expect(prepare).toHaveBeenCalledWith({})
  })

  it('accepts a pinned-provenance result for the requested account', async () => {
    const auth = makeAuth({ provenance: 'profile:acct-1:pinned', pinnedAccountId: 'acct-1' })
    const prepare = vi.fn().mockResolvedValue(auth)
    await expect(preparePinnableClaudeAuth(prepare, {}, 'acct-1')).resolves.toBe(auth)
    expect(prepare).toHaveBeenCalledWith({}, { accountId: 'acct-1' })
  })

  it('rejects a result whose provenance is for a different account', async () => {
    const prepare = vi.fn().mockResolvedValue(makeAuth({ provenance: 'profile:acct-2' }))
    await expect(preparePinnableClaudeAuth(prepare, {}, 'acct-1')).rejects.toThrow(
      'Orca could not prepare the requested Claude account for this launch. Check `orca account list` and retry.'
    )
  })
})

describe('markClaudePtySpawnedForAuth', () => {
  it('labels a pinned PTY with its account and leaves an unpinned one alone', () => {
    markClaudePtySpawnedForAuth({ id: 'pty-1' }, makeAuth({ pinnedAccountId: 'acct-1' }))
    markClaudePtySpawnedForAuth({ id: 'pty-2' }, makeAuth())
    markClaudePtySpawnedForAuth({ id: 'pty-3' }, null)
    expect(mocks.markPinnedClaudePtySpawned).toHaveBeenCalledTimes(1)
    expect(mocks.markPinnedClaudePtySpawned).toHaveBeenCalledWith('pty-1', 'acct-1')
  })

  it('records a launch that chose the active account, but not on a reattach', () => {
    markClaudePtySpawnedForAuth({ id: 'pty-1' }, makeAuth(), '__active__')
    markClaudePtySpawnedForAuth({ id: 'pty-2', isReattach: true }, makeAuth(), '__active__')
    expect(mocks.markClaudePtySpawnedOnActiveAccount).toHaveBeenCalledTimes(1)
    expect(mocks.markClaudePtySpawnedOnActiveAccount).toHaveBeenCalledWith('pty-1')
    expect(mocks.markPinnedClaudePtySpawned).not.toHaveBeenCalled()
  })

  it('leaves a reattached PTY on the account it already runs on', () => {
    markClaudePtySpawnedForAuth(
      { id: 'pty-1', isReattach: true },
      makeAuth({ pinnedAccountId: 'acct-2' })
    )
    expect(mocks.markPinnedClaudePtySpawned).not.toHaveBeenCalled()
  })
})

describe('pinned spawn environment', () => {
  it('drops an inherited OAuth token for a profile launch and applies the patch', () => {
    const auth = makeAuth({ envPatch: { CLAUDE_CONFIG_DIR: '/profiles/a' } })
    const env = withClaudeAuthSpawnEnv(
      { CLAUDE_CODE_OAUTH_TOKEN: 'tok', CLAUDE_SECURESTORAGE_CONFIG_DIR: '/other', KEEP: '1' },
      auth
    )
    expect(env).toEqual({ KEEP: '1', CLAUDE_CONFIG_DIR: '/profiles/a' })
    expect(claudeAuthEnvToDelete(auth)).toEqual([
      'CLAUDE_CODE_OAUTH_TOKEN',
      'CLAUDE_SECURESTORAGE_CONFIG_DIR'
    ])
  })

  it('leaves the environment alone without a Claude preparation', () => {
    const env = { CLAUDE_CODE_OAUTH_TOKEN: 'tok' }
    expect(withClaudeAuthSpawnEnv(env, null)).toBe(env)
    expect(claudeAuthEnvToDelete(null)).toEqual([])
  })
})
