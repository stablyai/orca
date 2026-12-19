import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, expect, it, vi } from 'vitest'
import { HostProjectSecretBindingStore } from './host-project-secret-binding-store'
import { ProjectSecretResolver } from './project-secret-resolver'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

const input = {
  projectId: 'demo',
  name: 'TOKEN',
  kind: 'proton-pass' as const,
  reference: 'pass://Team Vault/Service/API key'
}
const connectors = { protonPass: { enabled: true } }
const args = { projectId: input.projectId, declarations: [{ name: input.name }], connectors }
const success = {
  code: 0,
  signal: null,
  timedOut: false,
  stdout: '  fixture\nvalue\n\n',
  stderr: ''
}

afterEach(() => {
  vi.mocked(runProcess).mockReset()
})

it('keeps only a field reference on disk and does not reuse values after a lock or disconnect', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-project-pass-'))
  try {
    const file = path.join(dir, 'bindings.json')
    const store = new HostProjectSecretBindingStore(file)
    await expect(store.setBinding(input, {})).rejects.toThrow('disconnected')
    await expect(
      store.setBinding({ ...input, reference: 'pass://Team/Service' }, connectors)
    ).rejects.toThrow('pass://')
    await store.setBinding(input, connectors)
    expect(JSON.parse(await fs.readFile(file, 'utf8')).bindings[0].value).toEqual({
      kind: 'proton-pass',
      reference: input.reference
    })
    vi.mocked(runProcess)
      .mockResolvedValueOnce(success)
      .mockResolvedValueOnce({ ...success, code: 1, stderr: 'fixture diagnostic' })
    const host = new HostProjectSecretBindingStore(file)
    expect((await host.resolveEnv(args)).resolvedEnv).toEqual({ TOKEN: '  fixture\nvalue\n' })
    const locked = await host.checkReadiness(args)
    expect(locked.ready).toBe(false)
    expect(JSON.stringify(locked)).not.toContain('fixture')
    expect((await host.resolveEnv({ ...args, connectors: {} })).entries[0]?.status).toBe(
      'missing-binding'
    )
    vi.mocked(runProcess).mockResolvedValueOnce(success)
    const unlocked = await host.checkReadiness(args)
    expect(unlocked.ready).toBe(true)
    expect(JSON.stringify(unlocked)).not.toContain('fixture')
    expect(unlocked).not.toHaveProperty('resolvedEnv')
    await host.deleteBinding(input.projectId, input.name)
    expect((await host.resolveEnv(args)).ready).toBe(false)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

it('rejects whole items, URI overrides and disallowed vaults before resolving a persisted reference', async () => {
  const resolver = new ProjectSecretResolver({
    readHostVaultSecret: async () => null,
    allowedRefPrefixes: { protonPass: ['pass://Team/'] }
  })
  for (const reference of [
    'pass://Team/item',
    'pass://Team/item/ ',
    'pass://Team/item?foo/password',
    'pass://Team/item/#field',
    'pass://Team/item/totp?totp=uri',
    'pass://Team/item/\nfield',
    'pass://Other/item/password'
  ]) {
    const result = await resolver.resolve({
      ...args,
      bindings: [
        {
          projectId: 'demo',
          name: 'TOKEN',
          hostId: 'local',
          updatedAt: 1,
          value: { kind: 'proton-pass', reference }
        }
      ]
    })
    expect(result.entries[0]?.status).toBe('ref-rejected')
    expect(result.resolvedEnv).toEqual({})
  }
})
