import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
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
