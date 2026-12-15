import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { makeTestBot } from '../../../shared/bots/bot.test-fixture'
import { mergeProjectHostSetupCompatibilityState } from '../../persistence/tracking-repos/project-host-compatibility'
import { HostProjectSecretBindingStore } from './host-project-secret-binding-store'

it('keeps a promoted checkout’s local binding isolated and revokes it with its override', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'project-promotion-'))
  const envVarName = `DISPOSABLE_${randomUUID().replaceAll('-', '')}`
  try {
    process.env[envVarName] = randomUUID()
    const store = new HostProjectSecretBindingStore(join(dir, 'bindings.json'))
    const repo = {
      id: 'checkout',
      path: dir,
      displayName: 'api',
      badgeColor: '#146c54',
      addedAt: 1
    }
    const source = mergeProjectHostSetupCompatibilityState(
      { projects: [], projectHostSetups: [] },
      [repo]
    )
    const promoted = mergeProjectHostSetupCompatibilityState(source, [
      { ...repo, upstream: { owner: 'demo', repo: 'api' } }
    ])
    const project = promoted.projects[0]!
    const projectId = 'github:demo/api'
    const binding = { kind: 'host-env' as const, name: 'DISPOSABLE', envVarName }
    const request = { projectId, declarations: [{ name: binding.name, required: true }] }
    await store.setBinding({ ...binding, projectId: 'repo:checkout' })
    expect((await store.resolveEnv(request, project)).ready).toBe(true)
    expect((await store.resolveEnv(request, { ...project, sourceRepoIds: ['other'] })).ready).toBe(
      false
    )
    await store.setBinding({ ...binding, projectId, envVarName: `${envVarName}_UNSET` })
    expect((await store.resolveEnv(request, project)).ready).toBe(false)
    const revoked = store.deleteBinding(projectId, binding.name, project)
    expect((await store.resolveEnv(request, project)).ready).toBe(false)
    expect(await revoked).toBe(true)
    expect(await store.listSummaries('repo:checkout')).toHaveLength(0)
  } finally {
    delete process.env[envVarName]
    await rm(dir, { recursive: true, force: true })
  }
})

it('requires a fresh grant for any moved bot even when the promoted Project has the same secret name', () => {
  const repo = {
    id: 'checkout',
    path: '/checkout',
    displayName: 'api',
    badgeColor: '#146c54',
    addedAt: 1
  }
  const source = mergeProjectHostSetupCompatibilityState({ projects: [], projectHostSetups: [] }, [
    repo
  ])
  const moved = makeTestBot({ projectId: 'repo:checkout', projectSecretGrants: ['DISPOSABLE'] })
  const unchanged = makeTestBot({
    id: 'other',
    projectId: 'other',
    projectSecretGrants: ['DISPOSABLE']
  })
  const promoted = mergeProjectHostSetupCompatibilityState(
    {
      ...source,
      bots: [moved, unchanged],
      botsNewerAgents: [moved],
      botOfferDrafts: { draft: moved }
    },
    [{ ...repo, upstream: { owner: 'demo', repo: 'api' } }]
  )
  for (const bot of [
    promoted.bots?.[0],
    promoted.botsNewerAgents?.[0],
    promoted.botOfferDrafts?.draft
  ]) {
    expect(bot?.projectId).toBe('github:demo/api')
    expect(bot?.projectSecretGrants).toEqual([])
  }
  expect(promoted.bots?.[1]?.projectSecretGrants).toEqual(['DISPOSABLE'])
})

it('never picks a successor for a checkout ID that identifies two hosts', () => {
  const repo = {
    id: 'checkout',
    path: '/checkout',
    displayName: 'api',
    badgeColor: '#146c54',
    addedAt: 1
  }
  const source = mergeProjectHostSetupCompatibilityState({ projects: [], projectHostSetups: [] }, [
    repo
  ])
  const local = { ...repo, upstream: { owner: 'demo', repo: 'api' } }
  const remote = { ...repo, connectionId: 'remote', upstream: { owner: 'other', repo: 'api' } }
  const bot = makeTestBot({ projectId: 'repo:checkout' })
  const merged = mergeProjectHostSetupCompatibilityState({ ...source, bots: [bot] }, [
    local,
    remote
  ])
  expect(merged.projects.map((project) => project.promotedFromRepoId)).toEqual([
    undefined,
    undefined
  ])
  expect(merged.bots).toBeUndefined()
  const reloaded = mergeProjectHostSetupCompatibilityState({ ...merged, bots: [bot] }, [remote])
  expect(reloaded.bots).toBeUndefined()
})

it('detaches conflicting settings and revokes grants even when the portable ID stays the same', () => {
  const repo = {
    id: 'checkout',
    path: '/checkout',
    displayName: 'api',
    badgeColor: '#146c54',
    addedAt: 1,
    upstream: { owner: 'demo', repo: 'api' }
  }
  const source = mergeProjectHostSetupCompatibilityState({ projects: [], projectHostSetups: [] }, [
    repo
  ])
  source.projects[0]!.config = { instructionsPath: 'LOCAL.md' }
  const bot = makeTestBot({ projectId: 'github:demo/api', projectSecretGrants: ['DISPOSABLE'] })
  const replacement = { ...repo, connectionId: 'remote' }
  const result = mergeProjectHostSetupCompatibilityState({ ...source, bots: [bot] }, [replacement])
  expect(result.bots?.[0]?.projectSecretGrants).toEqual([])
  expect(result.projects[0]?.config).toBeUndefined()
  expect(
    result.unresolvedProjectSettings?.map((row) => [row.id, row.config?.instructionsPath])
  ).toEqual([['github:demo/api', 'LOCAL.md']])
  const next = mergeProjectHostSetupCompatibilityState(result, [replacement])
  expect(next.projects[0]?.config).toBeUndefined()
  expect(next.unresolvedProjectSettings).toBeUndefined()
})
