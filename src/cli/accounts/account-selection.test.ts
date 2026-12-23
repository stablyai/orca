import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AntigravityAccountSelectResult } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_SIGN_IN_WAIT_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { main } from '../index'
import { RuntimeClient } from '../runtime/client'
import { RuntimeRpcFailureError } from '../runtime/connection/types'

const select = ['account', 'select', '--agent', 'antigravity', '--account', 'b']
const roster =
  'Managed Antigravity accounts (2):\n  a  a@example.test\n  b  b@example.test (active)'

function accountState(selected: string): AntigravityAccountSelectResult {
  return {
    accounts: ['a', 'b'].map((id) => ({
      id,
      email: `${id}@example.test`,
      subject: null,
      authMethod: 'oauth',
      createdAt: 0,
      updatedAt: 0
    })),
    activeAccountId: selected,
    currentAccount: null,
    selectedAccountId: selected
  }
}

function reply<Result>(id: string, result: Result): RuntimeRpcSuccess<Result> {
  return { id, ok: true, result, _meta: { runtimeId: 'fixture-host' } }
}

function stubRpc(responses: Record<string, RuntimeRpcSuccess<unknown> | RuntimeRpcFailureError>) {
  vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (method) => {
    const response = responses[method]
    if (!response) {
      throw new Error(`Unexpected RPC method: ${method}`)
    }
    if (response instanceof RuntimeRpcFailureError) {
      throw response
    }
    return response
  })
}

function antigravityReplies() {
  return {
    'status.get': reply('status', { capabilities: [ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY] }),
    'accounts.antigravityList': reply('list', accountState('a'))
  }
}

describe('account selection CLI output', () => {
  let previousExitCode: typeof process.exitCode

  beforeEach(() => {
    previousExitCode = process.exitCode
    process.exitCode = undefined
    for (const name of [
      'ORCA_AGENT_SESSION_TOOL_TOKEN',
      'ORCA_TERMINAL_HANDLE',
      'ORCA_ENVIRONMENT',
      'ORCA_PAIRING_CODE',
      'ORCA_REMOTE_PAIRING',
      'ORCA_CLI_WSL_DISTRO',
      'HERMES_SESSION_ID',
      'HERMES_SESSION_CHAT_ID'
    ]) {
      vi.stubEnv(name, undefined)
    }
    vi.stubEnv('HERMES_HOME', join(tmpdir(), 'profiles', 'orca-account-cli-fixture'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(tmpdir(), 'orca-account-cli-fixture'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    process.exitCode = previousExitCode
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('reports the running terminal left on its previous account under Ask', async () => {
    stubRpc({
      ...antigravityReplies(),
      'accounts.antigravitySelect': reply('select', {
        ...accountState('b'),
        runningSessions: { restarting: 0, notMoved: 1, canRestart: 1 }
      })
    })

    await main(select, tmpdir())

    expect(console.log).toHaveBeenCalledExactlyOnceWith(
      `${roster}\n1 running terminal stayed on its previous account.`
    )
    expect(process.exitCode).toBeUndefined()
  })

  it('reports queued restarts, including fresh conversations, and terminals left behind', async () => {
    stubRpc({
      ...antigravityReplies(),
      'accounts.antigravitySelect': reply('select', {
        ...accountState('b'),
        runningSessions: { restarting: 3, notMoved: 2, fresh: 1 }
      })
    })

    await main(select, tmpdir())

    expect(console.log).toHaveBeenCalledExactlyOnceWith(
      `${roster}\n2 running terminals stayed on their previous account.\n3 terminal restarts were queued.\n1 of the queued restarts is set to start a new conversation.`
    )
  })

  it.each([
    ['omitted counts (desktop, WSL or older host)', undefined],
    ['zero counts', { restarting: 0, notMoved: 0, fresh: 0, canRestart: 0 }]
  ])('prints only the roster for %s', async (_description, runningSessions) => {
    stubRpc({
      ...antigravityReplies(),
      'accounts.antigravitySelect': reply('select', {
        ...accountState('b'),
        ...(runningSessions ? { runningSessions } : {})
      })
    })

    await main(select, tmpdir())

    expect(console.log).toHaveBeenCalledExactlyOnceWith(roster)
  })

  it('passes the complete JSON reply through unchanged', async () => {
    const response = reply('select', {
      ...accountState('b'),
      runningSessions: { restarting: 0, notMoved: 1, canRestart: 1 }
    })
    stubRpc({ ...antigravityReplies(), 'accounts.antigravitySelect': response })

    await main([...select, '--json'], tmpdir())

    expect(console.log).toHaveBeenCalledExactlyOnceWith(JSON.stringify(response, null, 2))
  })

  it('leaves Antigravity list and removal output as account rosters', async () => {
    const before = antigravityReplies()
    const state = accountState('a')
    stubRpc({
      ...before,
      'accounts.antigravityRemove': reply('rm', { ...state, accounts: state.accounts.slice(0, 1) })
    })

    await main(['account', 'list', '--agent', 'antigravity'], tmpdir())
    await main(['account', 'rm', '--agent', 'antigravity', '--account', 'b'], tmpdir())

    expect(vi.mocked(console.log).mock.calls).toEqual([
      ['Managed Antigravity accounts (2):\n  a  a@example.test (active)\n  b  b@example.test'],
      ['Managed Antigravity accounts (1):\n  a  a@example.test (active)']
    ])
  })

  it('leaves another provider’s selection output as an account roster', async () => {
    const account = { id: 'b', email: 'b@example.test' }
    stubRpc({
      'accounts.list': reply('list', { claude: { accounts: [account], activeAccountId: null } }),
      'accounts.selectClaude': reply('select', { accounts: [account], activeAccountId: 'b' })
    })

    await main(['account', 'select', '--agent', 'claude', '--account', 'b'], tmpdir())

    expect(console.log).toHaveBeenCalledExactlyOnceWith(
      'Managed Claude accounts (1):\n  system  System default\n  b  b@example.test (active)'
    )
  })

  it('prints a selection failure on stderr and exits unsuccessfully', async () => {
    stubRpc({
      ...antigravityReplies(),
      'accounts.antigravitySelect': new RuntimeRpcFailureError({
        id: 'select',
        ok: false,
        error: { code: 'runtime_error', message: 'Antigravity selection failed.' },
        _meta: { runtimeId: 'fixture-host' }
      })
    })

    await main(select, tmpdir())

    expect(console.log).not.toHaveBeenCalled()
    expect(console.error).toHaveBeenCalledExactlyOnceWith('Antigravity selection failed.')
    expect(process.exitCode).toBe(1)
  })

  it('waits out an Antigravity sign-in that another `account add` already sent its code to', async () => {
    const flow = { flowId: 'flow-1', intent: 'changeAccount' }
    stubRpc({
      ...antigravityReplies(),
      'status.get': reply('status', {
        capabilities: [
          ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
          ANTIGRAVITY_CHAT_SIGN_IN_WAIT_RUNTIME_CAPABILITY
        ]
      }),
      'accounts.antigravityChatSignInStart': reply('start', {
        flowId: 'flow-1',
        status: { revision: 4, auth: 'signedIn', flow: { ...flow, phase: 'verifying' } }
      }),
      'accounts.antigravityChatSignInWait': reply('wait', {
        revision: 5,
        auth: 'signedIn',
        flow: { ...flow, phase: 'signedIn' }
      }),
      'accounts.antigravityList': reply('list', accountState('b'))
    })

    await main(['account', 'add', '--agent', 'antigravity'], tmpdir())

    expect(console.error).not.toHaveBeenCalled()
    expect(console.log).toHaveBeenCalledExactlyOnceWith(roster)
    expect(process.exitCode).toBeUndefined()
  })

  it('reports an Antigravity add the host confirmed even when its account list then fails', async () => {
    const flow = { flowId: 'flow-1', intent: 'changeAccount' }
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    stubRpc({
      'status.get': reply('status', {
        capabilities: [
          ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
          ANTIGRAVITY_CHAT_SIGN_IN_WAIT_RUNTIME_CAPABILITY
        ]
      }),
      'accounts.antigravityChatSignInStart': reply('start', {
        flowId: 'flow-1',
        status: { revision: 4, auth: 'signedIn', flow: { ...flow, phase: 'verifying' } }
      }),
      'accounts.antigravityChatSignInWait': reply('wait', {
        revision: 5,
        auth: 'signedIn',
        flow: { ...flow, phase: 'signedIn' }
      }),
      'accounts.antigravityList': new RuntimeRpcFailureError({
        id: 'list',
        ok: false,
        error: { code: 'runtime_error', message: 'The account list is busy.' }
      })
    })

    await main(['account', 'add', '--agent', 'antigravity'], tmpdir())

    expect(console.error).not.toHaveBeenCalled()
    expect(stderr.mock.calls.join('')).toContain('Antigravity account added')
    expect(process.exitCode).toBeUndefined()
  })
})
