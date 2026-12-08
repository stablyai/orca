import { mkdtempSync, rmSync, statSync } from 'node:fs'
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
  const token = 'test-setup-token-0123456789abcdef'
  await putWorkerAccountGrant(
    data,
    {
      grantId: 'grant-0001',
      agent: 'claude',
      accountId: 'acct-a',
      credential: { kind: 'claude-setup-token', token }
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
  expect(env).toEqual({
    ORCA_LAUNCH_CLAUDE_CONFIG_DIR: join(
      data,
      'worker-account-grants',
      'peers',
      PEER,
      'claude-home'
    ),
    ORCA_LAUNCH_ACCOUNT_GRANT: 'grant-0001@peer-a'
  })
  if (process.platform !== 'win32') {
    const file = join(data, 'worker-account-grants', 'peers', PEER, 'grants', 'grant-0001.json')
    expect(statSync(file).mode & 0o077).toBe(0)
  }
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
        credential: { kind: 'claude-setup-token', token }
      },
      PEER
    )
  ).rejects.toThrow(/already exists/)
  // A login of the wrong kind is refused before anything is written.
  await expect(
    putWorkerAccountGrant(
      data,
      {
        grantId: 'grant-0002',
        agent: 'codex',
        accountId: 'acct-a',
        credential: { kind: 'claude-setup-token', token }
      },
      PEER
    )
  ).rejects.toThrow(/cannot run codex/)
  await expect(
    workerAccountGrantLaunchEnv(
      data,
      {
        grantId: 'grant-0002',
        agent: 'codex',
        accountId: 'acct-a'
      },
      PEER
    )
  ).rejects.toThrow(/not on this computer/)
})
