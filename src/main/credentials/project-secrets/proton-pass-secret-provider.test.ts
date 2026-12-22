import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, expect, it, vi } from 'vitest'
import { resolveProjectRuntimeContext } from '../../runtime/project-context/project-runtime-context-resolver'
import {
  applyProjectRecordUpdates,
  buildStandaloneProjectRecord
} from '../../persistence/tracking-repos/project-record-mutations'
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
  stdout: '  fixture\nvalue\n\r\n',
  stderr: ''
}

afterEach(() => {
  vi.useRealTimers()
  vi.mocked(runProcess).mockReset()
})

it('preserves each host’s Proton Pass decision across stale saves in either direction', () => {
  const primary = buildStandaloneProjectRecord([], { displayName: 'Primary' })
  const sibling = buildStandaloneProjectRecord([], { displayName: 'Sibling' })
  const other = { onepassword: { enabled: true } }
  const both = { ...other, ...connectors }
  applyProjectRecordUpdates(sibling, { enableProtonPass: true }, () => {})
  for (const secretConnectors of [both, other]) {
    const config = { secretConnectors }
    applyProjectRecordUpdates(primary, { config }, () => {})
    applyProjectRecordUpdates(sibling, { config: primary.config }, () => {})
    expect(primary.config?.secretConnectors).toEqual(other)
    expect(sibling.config?.secretConnectors).toEqual(both)
  }
  for (const host of [primary, sibling]) {
    applyProjectRecordUpdates(host, { enableProtonPass: true }, () => {})
    expect(host.config?.secretConnectors).toEqual(both)
    applyProjectRecordUpdates(host, { enableProtonPass: false }, () => {})
    applyProjectRecordUpdates(host, { config: { secretConnectors: both } }, () => {})
    expect(host.config?.secretConnectors).toEqual(other)
  }
})

it.each([
  { shared: false, cancel: false },
  { shared: true, cancel: false },
  { shared: false, cancel: true },
  { shared: true, cancel: true }
])(
  'isolates a build leaving a Proton Pass lookup (shared=$shared, cancel=$cancel)',
  async ({ shared, cancel }) => {
    vi.useFakeTimers()
    const declarations = [
      { name: 'TOKEN', required: false },
      { name: 'NEXT', required: true },
      { name: 'PACKAGE_KEY', required: true },
      { name: 'UNBOUND', required: true }
    ].map((decl) => ({ ...decl, stage: 'build' as const }))
    const project = buildStandaloneProjectRecord([], {
      id: 'demo',
      displayName: 'Demo',
      config: { secretDeclarations: declarations }
    })
    const resolver = new ProjectSecretResolver({ readHostVaultSecret: async () => 'package' })
    const gate = Promise.withResolvers<void>()
    const reads: string[] = []
    let cancelled = false
    vi.mocked(runProcess).mockImplementation(async ({ args = [], signal }) => {
      reads.push(args[2]!)
      signal?.addEventListener('abort', () => {
        cancelled = true
      })
      await gate.promise
      return success
    })
    const launch = (timeoutMs?: number, signal?: AbortSignal) =>
      resolveProjectRuntimeContext({
        store: {
          getProjects: () => [project],
          getRepo: () => undefined,
          getProjectHostSetups: () => []
        },
        projectId: project.id,
        principal: { kind: 'user-terminal' },
        stage: 'build',
        signal,
        timeoutMs,
        resolveSecrets: (params) =>
          resolver.resolve({
            ...params,
            bindings: ['TOKEN', 'NEXT', 'PACKAGE_KEY'].map((name) => ({
              projectId: project.id,
              hostId: 'local',
              name,
              updatedAt: 1,
              value:
                name === 'PACKAGE_KEY'
                  ? { kind: 'host-vault', sealedRef: 'package' }
                  : { kind: 'proton-pass', reference: `pass://Team/Service/${name}` }
            }))
          })
      })
    const controller = new AbortController()
    const other = shared ? launch() : undefined
    await vi.advanceTimersByTimeAsync(0)
    const short = launch(10, controller.signal)
    await vi.advanceTimersByTimeAsync(0)
    if (cancel) {
      controller.abort()
      await expect(short).rejects.toMatchObject({ name: 'AbortError' })
    } else {
      await vi.advanceTimersByTimeAsync(11)
      const result = await short
      expect(result.timedOut).toBe(true)
      expect(result.env).toEqual({ PACKAGE_KEY: 'package' })
      expect(result.missingRequiredSecrets).toEqual(['UNBOUND'])
      expect(result.failedRequiredSecrets).toEqual([
        { name: 'NEXT', error: 'Proton Pass lookup timed out.' }
      ])
    }
    expect(cancelled).toBe(!shared)
    gate.resolve()
    await vi.advanceTimersByTimeAsync(0)
    if (other) {
      expect((await other).env).toEqual({
        PACKAGE_KEY: 'package',
        TOKEN: '  fixture\nvalue\n\r',
        NEXT: '  fixture\nvalue\n\r'
      })
    }
    expect(reads).toEqual(
      shared
        ? ['pass://Team/Service/TOKEN', 'pass://Team/Service/NEXT']
        : ['pass://Team/Service/TOKEN']
    )
  }
)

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
    const persisted = JSON.parse(await fs.readFile(file, 'utf8'))
    expect(persisted.bindings[0].value).toEqual({ kind: 'host-vault', sealedRef: input.reference })
    expect(persisted.sealedBlobs).toEqual({})
    const downgrade = await new ProjectSecretResolver({
      readHostVaultSecret: async () => null
    }).resolve({ ...args, bindings: persisted.bindings })
    expect(downgrade.ready).toBe(false)
    expect(downgrade.entries).toMatchObject([
      { name: 'TOKEN', required: true, status: 'resolution-failed' }
    ])
    expect(await store.listSummaries('demo')).toMatchObject([
      { name: 'TOKEN', kind: 'proton-pass', referenceDisplay: input.reference }
    ])
    vi.mocked(runProcess)
      .mockResolvedValueOnce(success)
      .mockResolvedValueOnce({ ...success, code: 1, stderr: 'fixture diagnostic' })
    const host = new HostProjectSecretBindingStore(file)
    expect((await host.resolveEnv(args)).resolvedEnv).toEqual({ TOKEN: '  fixture\nvalue\n\r' })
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

it.each(['disconnect', 'reconnect', 'replace', 'delete'])(
  'stops queued reads and withholds in-flight fields on %s',
  async (change) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-project-pass-'))
    try {
      const store = new HostProjectSecretBindingStore(path.join(dir, 'bindings.json'))
      await store.setBinding(input, connectors)
      await store.setBinding(
        { ...input, name: 'NEXT', reference: 'pass://Team Vault/Service/Next' },
        connectors
      )
      const config = { secretConnectors: connectors }
      const project = buildStandaloneProjectRecord([], { id: 'demo', displayName: 'Demo', config })
      const reads: string[] = []
      vi.mocked(runProcess).mockImplementation(async ({ args = [] }) => {
        reads.push(args[2]!)
        if (change === 'delete') {
          await store.deleteBinding(input.projectId, 'NEXT')
        } else if (change === 'replace') {
          await store.setBinding(
            { ...input, reference: 'pass://Team Vault/Service/Replacement' },
            connectors
          )
        } else {
          applyProjectRecordUpdates(project, { enableProtonPass: false }, () => {})
          if (change === 'reconnect') {
            applyProjectRecordUpdates(project, { enableProtonPass: true }, () => {})
          }
        }
        return success
      })
      const result = await store.resolveEnv({
        ...args,
        declarations: [{ name: 'TOKEN' }, { name: 'NEXT' }],
        getProject: () => project
      })
      expect(reads).toEqual([input.reference])
      expect(result.ready).toBe(false)
      expect(result.resolvedEnv).toEqual({})
      expect(result.entries.map((e) => e.status)).toEqual([
        'resolution-failed',
        'resolution-failed'
      ])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }
)
