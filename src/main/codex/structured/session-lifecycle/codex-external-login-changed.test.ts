import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { codexExternalLoginChanged } from './codex-external-login-changed'

it('distinguishes a replaced login from a credential refresh on a retained process', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-codex-external-login-'))
  const authPath = join(home, 'auth.json')
  const startedAt = Date.UTC(2026, 0, 1)
  const writeLogin = async (email: string, revision: number) => {
    const claims = Buffer.from(JSON.stringify({ email })).toString('base64url')
    await writeFile(
      authPath,
      JSON.stringify({ tokens: { id_token: `e30.${claims}.test`, account_id: 'same-workspace' } })
    )
    const timestamp = new Date(startedAt + revision)
    await utimes(authPath, timestamp, timestamp)
  }
  try {
    await writeLogin('first@example.invalid', 1_000)
    const retained = codexExternalLoginChanged(
      {
        request: async () => ({
          account: { type: 'chatgpt', email: 'first@example.invalid' },
          workspaceRouting: { chatgptAccountId: 'same-workspace' }
        })
      },
      home,
      startedAt
    )
    expect(await retained()).toBe(false)

    await writeLogin('second@example.invalid', 2_000)
    expect(await retained()).toBe(true)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
