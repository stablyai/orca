import { expect, it } from 'vitest'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getSkillUpdateRun, runAutomaticSkillUpdate } from './skill-update-run-store'

it('keeps a returning machine busy until its own update settles', async () => {
  const target = { kind: 'environment', environmentId: 'lab' } as const
  const pair = (hostKeyFingerprint: string, pairingRevision: number) =>
    replaceRuntimeEnvironmentRevisions(
      [{ id: 'lab', createdAt: 1, hostKeyFingerprint, pairingRevision }],
      { retired: ['lab'], sameHost: [] }
    )
  pair('a', 1)
  const reply = Promise.withResolvers<void>()
  const first = runAutomaticSkillUpdate(target, ['orca'], () => reply.promise)

  pair('b', 2)
  const onB = getSkillUpdateRun('runtime:lab')
  pair('a', 3)
  const retry = await runAutomaticSkillUpdate(target, ['orca'], () => Promise.resolve())
  reply.resolve()
  await first
  const finished = getSkillUpdateRun('runtime:lab')
  replaceRuntimeEnvironmentRevisions([])

  expect(onB.state).toBe('idle')
  expect(retry).toBeNull()
  expect(finished.state).toBe('idle')
})
