import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { requireExternalClaudePolicy } from './claude-external-managed-policy'

vi.mock('../../configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: (env: Record<string, string>) =>
    join(env.FIXTURE_ROOT, 'managed-settings.json')
}))

it('refuses managed hooks, policy helpers, unreadable policy and account policy before launching', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'a2a-managed-policy-'))
  const env = { FIXTURE_ROOT: directory }
  const clear = {
    effective: {},
    provenance: {},
    sources: [],
    machinePolicy: { didNotLoad: false as const }
  }
  try {
    await expect(
      requireExternalClaudePolicy(directory, directory, env, async () => clear)
    ).resolves.toBeUndefined()
    for (const settings of [
      {
        hooks: {
          SessionStart: [{ hooks: [{ type: 'command' as const, command: 'private-hook' }] }]
        }
      },
      { policyHelper: { path: '/private/helper' } },
      { model: 'managed-model' }
    ]) {
      await expect(
        requireExternalClaudePolicy(directory, directory, env, async () => ({
          ...clear,
          sources: [{ source: 'managed', settings }]
        }))
      ).rejects.toThrow('inherited or unverifiable')
    }
    await expect(
      requireExternalClaudePolicy(directory, directory, env, async () => ({
        ...clear,
        machinePolicy: { didNotLoad: ['file'] }
      }))
    ).rejects.toThrow('unverifiable')
    await expect(
      requireExternalClaudePolicy(directory, directory, env, async () => ({
        ...clear,
        machinePolicy: undefined
      }))
    ).rejects.toThrow('unverifiable')
    await writeFile(join(directory, 'remote-settings.json'), '{}')
    await expect(
      requireExternalClaudePolicy(directory, directory, env, async () => clear)
    ).rejects.toThrow('inherited')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
