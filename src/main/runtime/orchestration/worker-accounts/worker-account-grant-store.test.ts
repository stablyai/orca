import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { putWorkerAccountGrant, workerAccountGrantLaunchEnv } from './worker-account-grant-store'

// Seeding copies the running user's own Claude state; a test never reads it.
vi.mock('./worker-claude-home-setup', async () => {
  const { mkdir } = await import('node:fs/promises')
  return {
    prepareWorkerClaudeHome: async (home: string) => {
      await mkdir(home, { recursive: true, mode: 0o700 })
    }
  }
})

const PEER = 'peer-a'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function userData(): string {
  const root = mkdtempSync(join(tmpdir(), 'grant-store-'))
  roots.push(root)
  return root
}

it('launches only the account a grant names, from private files outside the worktree', async () => {
  const data = userData()
  const credential = {
    kind: 'credential-gateway-launch' as const,
    token: 'ocg_fixture0123456789abcdefghijklmnopqrstuvwxyz',
    gatewayUrl: 'https://gateway.example.test'
  }
  await putWorkerAccountGrant(
    data,
    {
      grantId: 'grant-0001',
      agent: 'claude',
      accountId: 'acct-a',
      credential
    },
    PEER
  )
  const env = await workerAccountGrantLaunchEnv(
    data,
    {
      grantId: 'grant-0001',
      agent: 'claude',
      accountId: 'acct-a'
    },
    PEER
  )
  expect(env.ANTHROPIC_BASE_URL).toBe('https://gateway.example.test/anthropic')
  // A start naming another account, or another agent, never runs on this login.
  await expect(
    workerAccountGrantLaunchEnv(
      data,
      {
        grantId: 'grant-0001',
        agent: 'claude',
        accountId: 'acct-b'
      },
      PEER
    )
  ).rejects.toThrow(/not on this computer/)
  await expect(
    workerAccountGrantLaunchEnv(
      data,
      {
        grantId: 'grant-0001',
        agent: 'codex',
        accountId: 'acct-a'
      },
      PEER
    )
  ).rejects.toThrow(/not on this computer/)
  // Another paired coordinator cannot launch on this grant.
  await expect(
    workerAccountGrantLaunchEnv(
      data,
      { grantId: 'grant-0001', agent: 'claude', accountId: 'acct-a' },
      'peer-b'
    )
  ).rejects.toThrow(/not on this computer/)
  // Under one id a coordinator re-puts only the same login; another account there is refused.
  await expect(
    putWorkerAccountGrant(
      data,
      {
        grantId: 'grant-0001',
        agent: 'claude',
        accountId: 'acct-b',
        credential
      },
      PEER
    )
  ).rejects.toThrow(/already exists/)
  // A paired coordinator cannot install a direct provider login.
  await expect(
    putWorkerAccountGrant(
      data,
      {
        grantId: 'grant-0002',
        agent: 'claude',
        accountId: 'acct-a',
        credential: { kind: 'claude-setup-token', token: 'fixture-provider-credential' }
      },
      PEER
    )
  ).rejects.toThrow(/only HTTPS credential gateway grants/)
  await expect(
    workerAccountGrantLaunchEnv(
      data,
      {
        grantId: 'grant-0002',
        agent: 'claude',
        accountId: 'acct-a'
      },
      PEER
    )
  ).rejects.toThrow(/not on this computer/)
})
