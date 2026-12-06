import type * as React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHubHostAuthStatus } from '../../../../../shared/github/accounts/github-host-auth'

type Call = { method: string; params: unknown; resolve: (value: unknown) => void }
const calls: Call[] = []

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_target: unknown, method: string, params: unknown) =>
    new Promise((resolve) => calls.push({ method, params, resolve }))
}))

// The store getter without React: the hook only reads the module state through useSyncExternalStore.
vi.mock('react', async (load) => ({
  ...(await load<typeof React>()),
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read()
}))

const {
  cancelGitHubHostSignIn,
  closeGitHubHostSignIn,
  openGitHubHostSignIn,
  restartGitHubHostSignIn,
  useGitHubHostSignInDialog
} = await import('./github-host-sign-in')

const target = { kind: 'local' } as const
const waiting = (flowId: string): GitHubHostAuthStatus => ({
  flowId,
  provider: 'github',
  revision: 1,
  phase: 'waiting',
  prompt: { userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device' }
})

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve()
  }
}

function pending(method: string): Call {
  const call = calls.find((c) => c.method === method)
  if (!call) {
    throw new Error(`no pending ${method}`)
  }
  calls.splice(calls.indexOf(call), 1)
  return call
}

// Module state outlives a test, so answer whatever is left until the host request chain is idle.
afterEach(async () => {
  closeGitHubHostSignIn()
  while (calls.length > 0) {
    calls.splice(0).forEach((c) => c.resolve({ ...waiting('done'), phase: 'cancelled' }))
    await settle()
  }
})

describe('GitHub host sign-in attempts', () => {
  it('stays cancelled and ends the host flow when start answers after Cancel', async () => {
    openGitHubHostSignIn(target)
    await settle()
    const start = pending('github.hostAuth.start')
    cancelGitHubHostSignIn()
    start.resolve(waiting('flow-1'))
    await settle()

    expect(useGitHubHostSignInDialog()?.view).toEqual({ phase: 'cancelled' })
    expect(calls.map((c) => [c.method, c.params])).toEqual([
      ['github.hostAuth.cancel', { flowId: 'flow-1' }]
    ])
  })

  it("sends a restart's start only after the stale flow's cancel has answered", async () => {
    openGitHubHostSignIn(target)
    await settle()
    const staleStart = pending('github.hostAuth.start')
    cancelGitHubHostSignIn()
    restartGitHubHostSignIn()
    staleStart.resolve(waiting('flow-1'))
    await settle()
    expect(calls.map((c) => c.method)).toEqual(['github.hostAuth.cancel'])

    pending('github.hostAuth.cancel').resolve({ ...waiting('flow-1'), phase: 'cancelled' })
    await settle()
    pending('github.hostAuth.start').resolve(waiting('flow-2'))
    await settle()

    expect(useGitHubHostSignInDialog()?.view).toMatchObject({ phase: 'waiting' })
    expect(calls.map((c) => [c.method, c.params])).toEqual([
      ['github.hostAuth.wait', { flowId: 'flow-2', afterRevision: 1 }]
    ])
  })
})
