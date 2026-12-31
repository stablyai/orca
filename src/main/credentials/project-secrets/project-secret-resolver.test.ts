import { describe, expect, it } from 'vitest'
import {
  summarizeSecretBinding,
  type HostProjectSecretBinding
} from '#shared/project/secrets/project-secret-types'
import { ProjectSecretResolver } from './project-secret-resolver'

describe('ProjectSecretResolver', () => {
  it('discards an old personal result when the profile and domain change while another provider waits', async () => {
    const oldStarted = Promise.withResolvers<void>()
    const oldValue = Promise.withResolvers<string>()
    const awsValue = Promise.withResolvers<string>()
    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async () => null,
      awsFetchSecretString: () => awsValue.promise,
      infisicalCliSessionBatchRunner: async (_queries, host) => {
        if (host.profile === 'old-profile') {
          oldStarted.resolve()
          return { resolved: new Map([['DB', await oldValue.promise]]), errors: new Map() }
        }
        return { resolved: new Map([['DB', 'new-value']]), errors: new Map() }
      }
    })
    const common = { projectId: 'mixed', hostId: 'local', updatedAt: 1 } as const
    const run = (profile: string, domain: string) =>
      resolver.resolve({
        projectId: common.projectId,
        declarations: [{ name: 'DB' }, { name: 'AUX' }],
        bindings: [
          { ...common, name: 'DB', value: { kind: 'infisical', secretKey: 'DB' } },
          { ...common, name: 'AUX', value: { kind: 'aws-secrets-manager', secretId: 'fixture' } }
        ],
        infisical: {
          infisicalProjectId: 'fixture',
          environment: 'dev',
          path: '/',
          auth: { mode: 'cli-session', profile, domain }
        }
      })
    const old = run('old-profile', 'https://old.invalid')
    await oldStarted.promise
    const current = run('new-profile', 'https://new.invalid')
    awsValue.resolve('aux-value')
    oldValue.resolve('superseded-value')
    expect((await old).resolvedEnv).toEqual({ AUX: 'aux-value' })
    expect((await current).resolvedEnv).toEqual({ AUX: 'aux-value', DB: 'new-value' })
  })
  it('rotates cached Infisical results with host identity and rejects credential aliases', async () => {
    let fetched = 'first-value'
    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async () => null,
      readHostEnv: () => 'host-token-that-must-not-be-injected',
      infisicalBatchRunner: async (queries) => ({
        resolved: new Map(
          queries.map((query) => [query.name, `${query.environment}:${query.path}:${fetched}`])
        ),
        errors: new Map()
      })
    })
    const base = { projectId: 'local-project', hostId: 'local', updatedAt: 1 } as const
    const args = {
      projectId: base.projectId,
      declarations: [{ name: 'DATABASE_URL', stage: 'runtime' }],
      bindings: [
        {
          ...base,
          name: 'DATABASE_URL',
          value: { kind: 'infisical', secretKey: 'DB', environment: 'prod' }
        },
        {
          ...base,
          name: 'ALIAS',
          value: { kind: 'host-env', envVarName: 'INFISICAL_TOKEN' }
        }
      ] satisfies HostProjectSecretBinding[],
      envToDelete: ['INFISICAL_TOKEN', 'INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN'],
      infisical: {
        infisicalProjectId: 'remote-project',
        environment: 'dev',
        path: '/backend',
        auth: {
          mode: 'machine',
          host: {
            domain: 'https://one.example',
            credentials: { INFISICAL_TOKEN: 'synthetic-first' }
          }
        }
      }
    } as const
    expect((await resolver.resolve(args)).resolvedEnv).toEqual({
      DATABASE_URL: 'prod:/backend:first-value'
    })
    fetched = 'next-value'
    expect((await resolver.resolve(args)).resolvedEnv).toEqual({
      DATABASE_URL: 'prod:/backend:first-value'
    })
    const identityChanged = {
      ...args,
      infisical: {
        ...args.infisical,
        auth: {
          ...args.infisical.auth,
          host: {
            ...args.infisical.auth.host,
            credentials: { INFISICAL_TOKEN: 'synthetic-second' }
          }
        }
      }
    }
    expect((await resolver.resolve(identityChanged)).resolvedEnv).toEqual({
      DATABASE_URL: 'prod:/backend:next-value'
    })
    fetched = 'other-instance'
    const domainChanged = {
      ...identityChanged,
      infisical: {
        ...identityChanged.infisical,
        auth: {
          ...identityChanged.infisical.auth,
          host: { ...identityChanged.infisical.auth.host, domain: 'https://two.example' }
        }
      }
    }
    expect((await resolver.resolve(domainChanged)).resolvedEnv).toEqual({
      DATABASE_URL: 'prod:/backend:other-instance'
    })
    expect((await resolver.resolve({ ...domainChanged, stage: 'build' })).resolvedEnv).toEqual({})
    const alias = await resolver.resolve({ ...domainChanged, declarations: [{ name: 'ALIAS' }] })
    expect(alias.ready).toBe(false)
    expect(alias.resolvedEnv).toEqual({})
    expect(alias.entries[0]?.status).toBe('ref-rejected')
    const disconnected = await resolver.resolve({ ...domainChanged, infisical: undefined })
    expect(disconnected.resolvedEnv).toEqual({})
    fetched = 'reconnected-value'
    expect((await resolver.resolve(domainChanged)).resolvedEnv).toEqual({
      DATABASE_URL: 'prod:/backend:reconnected-value'
    })
  })

  it('fails closed on missing required bindings and rejects refs outside host allowlist', async () => {
    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async () => null,
      allowedRefPrefixes: {
        onepassword: ['op://TeamVault/'],
        awsSecretsManager: ['arn:aws:secretsmanager:us-east-1:123:secret:dev/']
      }
    })

    const result = await resolver.resolve({
      projectId: 'proj_sec',
      declarations: [
        { name: 'MISSING_REQ', required: true },
        { name: 'BAD_OP', required: true },
        { name: 'BAD_AWS', required: true },
        { name: 'OPTIONAL_VAR', required: false }
      ],
      bindings: [
        {
          projectId: 'proj_sec',
          hostId: 'local',
          name: 'BAD_OP',
          value: { kind: 'onepassword', reference: 'op://Personal/bank/pin' },
          updatedAt: 100
        },
        {
          projectId: 'proj_sec',
          hostId: 'local',
          name: 'BAD_AWS',
          value: {
            kind: 'aws-secrets-manager',
            secretId: 'arn:aws:secretsmanager:us-east-1:123:secret:prod/root'
          },
          updatedAt: 100
        }
      ]
    })

    expect(result.ready).toBe(false)
    expect(result.resolvedEnv).toEqual({})
    const byName = new Map(result.entries.map((e) => [e.name, e.status]))
    expect(byName.get('MISSING_REQ')).toBe('missing-binding')
    expect(byName.get('BAD_OP')).toBe('ref-rejected')
    expect(byName.get('BAD_AWS')).toBe('ref-rejected')
    expect(byName.get('OPTIONAL_VAR')).toBe('missing-binding')
  })

  it('keeps AWS values cached while rechecking personal secrets and refreshing both for Check', async () => {
    let aws = 'aws-initial'
    let personal = 'session-initial'
    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async () => null,
      awsFetchSecretString: async () => aws,
      infisicalCliSessionBatchRunner: async () => ({
        resolved: new Map([['DB', personal]]),
        errors: new Map()
      })
    })
    const binding = { projectId: 'mixed', hostId: 'local', updatedAt: 1 } as const
    const input = {
      projectId: 'mixed',
      declarations: [{ name: 'DB' }, { name: 'AWS' }],
      bindings: [
        { ...binding, name: 'DB', value: { kind: 'infisical', secretKey: 'DB' } },
        { ...binding, name: 'AWS', value: { kind: 'aws-secrets-manager', secretId: 'fixture' } }
      ] satisfies HostProjectSecretBinding[],
      infisical: {
        infisicalProjectId: 'fixture',
        environment: 'dev',
        path: '/',
        auth: { mode: 'cli-session', profile: 'demo-eu' }
      }
    } as const
    expect((await resolver.resolve(input)).resolvedEnv).toEqual({
      AWS: 'aws-initial',
      DB: 'session-initial'
    })
    aws = 'aws-updated'
    personal = 'session-updated'
    expect((await resolver.resolve(input)).resolvedEnv).toEqual({
      AWS: 'aws-initial',
      DB: 'session-updated'
    })
    expect((await resolver.resolve({ ...input, fresh: true })).resolvedEnv).toEqual({
      AWS: 'aws-updated',
      DB: 'session-updated'
    })
  })

  it('redacts sealedRef from wire-safe secret binding summaries', () => {
    const summary = summarizeSecretBinding({
      projectId: 'proj_1',
      hostId: 'local',
      name: 'API_KEY',
      value: { kind: 'host-vault', sealedRef: 'internal-key-secret-blob' },
      updatedAt: 500
    })
    expect(summary).toEqual({
      name: 'API_KEY',
      kind: 'host-vault',
      updatedAt: 500
    })
    expect(JSON.stringify(summary)).not.toContain('internal-key-secret-blob')
  })

  it('excludes runtime-only secrets during build stage and never caches failed resolutions', async () => {
    let attempts = 0
    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async (ref) => (ref === 'vault:build' ? 'npm_token_1' : 'runtime_only'),
      awsFetchSecretString: async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('SSO token expired')
        }
        return 'recovered-secret'
      }
    })

    const declarations = [
      { name: 'NPM_TOKEN', required: true, stage: 'both' as const },
      { name: 'PROD_API_KEY', required: true, stage: 'runtime' as const }
    ]
    const bindings: HostProjectSecretBinding[] = [
      {
        projectId: 'proj_stage',
        hostId: 'local',
        name: 'NPM_TOKEN',
        value: { kind: 'host-vault', sealedRef: 'vault:build' },
        updatedAt: 1
      },
      {
        projectId: 'proj_stage',
        hostId: 'local',
        name: 'PROD_API_KEY',
        value: { kind: 'aws-secrets-manager', secretId: 'prod/key' },
        updatedAt: 1
      }
    ]

    const buildRes = await resolver.resolve({
      projectId: 'proj_stage',
      declarations,
      bindings,
      stage: 'build'
    })
    expect(buildRes.ready).toBe(true)
    expect(buildRes.resolvedEnv).toEqual({ NPM_TOKEN: 'npm_token_1' })
    expect(attempts).toBe(0)

    const firstRuntime = await resolver.resolve({
      projectId: 'proj_stage',
      declarations,
      bindings,
      stage: 'runtime'
    })
    expect(firstRuntime.ready).toBe(false)
    expect(attempts).toBe(1)

    const secondRuntime = await resolver.resolve({
      projectId: 'proj_stage',
      declarations,
      bindings,
      stage: 'runtime'
    })
    expect(secondRuntime.ready).toBe(true)
    expect(secondRuntime.resolvedEnv).toEqual({
      NPM_TOKEN: 'npm_token_1',
      PROD_API_KEY: 'recovered-secret'
    })
    expect(attempts).toBe(2)
  })

  it('keeps a required secret failing closed when an optional resolve of it is in flight', async () => {
    const { promise: gate, resolve: release } = Promise.withResolvers<void>()
    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async () => null,
      onePasswordBatchRunner: async (queries) => {
        await gate
        return {
          resolved: new Map(),
          errors: new Map(queries.map((q) => [q.name, '1Password is locked']))
        }
      }
    })
    const binding: HostProjectSecretBinding = {
      projectId: 'proj_op',
      hostId: 'local',
      name: 'TOKEN',
      value: { kind: 'onepassword', reference: 'op://Eng/api/token' },
      updatedAt: 1
    }
    const optional = resolver.resolve({
      projectId: 'proj_op',
      declarations: [{ name: 'TOKEN', required: false }],
      bindings: [binding]
    })
    // A bot grant forces required on the same secret name.
    const required = resolver.resolve({
      projectId: 'proj_op',
      declarations: [{ name: 'TOKEN', required: true }],
      bindings: [binding]
    })
    release()

    expect((await optional).ready).toBe(true)
    expect((await required).ready).toBe(false)
  })

  it('keeps resolves over a replaced binding from serving or caching the old source', async () => {
    const gates = new Map(
      ['op://Eng/api/old', 'op://Eng/api/new'].map((ref) => [ref, Promise.withResolvers<void>()])
    )
    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async () => null,
      onePasswordBatchRunner: async (queries) => {
        await gates.get(queries[0].reference)?.promise
        return {
          resolved: new Map(queries.map((q) => [q.name, `resolved:${q.reference}`])),
          errors: new Map()
        }
      }
    })
    const argsFor = (reference: string) => {
      const binding: HostProjectSecretBinding = {
        projectId: 'proj_op',
        hostId: 'local',
        name: 'TOKEN',
        value: { kind: 'onepassword', reference },
        updatedAt: 1
      }
      return {
        projectId: 'proj_op',
        declarations: [{ name: 'TOKEN', required: true }],
        bindings: [binding]
      }
    }

    const oldArgs = argsFor('op://Eng/api/old')
    const newArgs = argsFor('op://Eng/api/new')
    const newEnv = { TOKEN: 'resolved:op://Eng/api/new' }

    const startedBeforeUpdate = resolver.resolve(oldArgs)
    resolver.invalidate('proj_op')
    const current = resolver.resolve(newArgs)
    gates.get('op://Eng/api/new')?.resolve()
    expect((await current).resolvedEnv).toEqual(newEnv)
    gates.get('op://Eng/api/old')?.resolve()
    await startedBeforeUpdate
    expect((await resolver.resolve(newArgs)).resolvedEnv).toEqual(newEnv)

    resolver.invalidate('proj_op')
    // Read the bindings before an update but reached the resolver after it.
    const readBeforeUpdate = resolver.resolve(oldArgs)
    expect((await resolver.resolve(newArgs)).resolvedEnv).toEqual(newEnv)
    await readBeforeUpdate
  })

  it('prevents an in-flight resolve from re-seeding cache after invalidation', async () => {
    const gates = Array.from({ length: 4 }, () => Promise.withResolvers<void>())
    let opBatchCalls = 0
    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async () => null,
      onePasswordBatchRunner: async (queries) => {
        const call = ++opBatchCalls
        await gates[call - 1]?.promise
        return {
          resolved: new Map(queries.map((q) => [q.name, `v${call}`])),
          errors: new Map()
        }
      }
    })
    const binding: HostProjectSecretBinding = {
      projectId: 'proj_op',
      hostId: 'local',
      name: 'TOKEN',
      value: { kind: 'onepassword', reference: 'op://Eng/api/token' },
      updatedAt: 1
    }
    const args = {
      projectId: 'proj_op',
      declarations: [{ name: 'TOKEN', required: true }],
      bindings: [binding]
    }

    // Per-project invalidation: a late settle must not overwrite a newer cached secret.
    const first = resolver.resolve(args)
    resolver.invalidate('proj_op')
    const second = resolver.resolve(args)
    gates[1].resolve()
    expect((await second).resolvedEnv).toEqual({ TOKEN: 'v2' })
    gates[0].resolve()
    expect((await first).resolvedEnv).toEqual({ TOKEN: 'v1' })
    expect((await resolver.resolve(args)).resolvedEnv).toEqual({ TOKEN: 'v2' })
    expect(opBatchCalls).toBe(2)

    // Global invalidation: a pre-invalidation fresh resolve must not re-seed an empty cache.
    const third = resolver.resolve({ ...args, fresh: true })
    resolver.invalidate()
    gates[2].resolve()
    expect((await third).resolvedEnv).toEqual({ TOKEN: 'v3' })
    const fourth = resolver.resolve(args)
    gates[3].resolve()
    expect((await fourth).resolvedEnv).toEqual({ TOKEN: 'v4' })
    expect(opBatchCalls).toBe(4)
  })

  it('keeps an environment-backed lookup when a token-less pinned host resolves', async () => {
    const pending = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let fetches = 0
    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async () => null,
      infisicalBatchRunner: async (queries) => {
        fetches += 1
        if (fetches === 2) {
          started.resolve()
          await pending.promise
        }
        return {
          resolved: new Map(queries.map((query) => [query.name, 'kept'])),
          errors: new Map()
        }
      }
    })
    const binding = (projectId: string): HostProjectSecretBinding => ({
      projectId,
      hostId: 'local',
      name: 'DB',
      value: { kind: 'infisical', secretKey: 'DB' },
      updatedAt: 1
    })
    const resolveProject = (
      projectId: string,
      host: {
        domain?: string
        credentials: { INFISICAL_TOKEN?: string }
        pinned?: boolean
        environmentBacked?: boolean
      },
      fresh = false
    ) =>
      resolver.resolve({
        projectId,
        declarations: [{ name: 'DB' }],
        bindings: [binding(projectId)],
        infisical: {
          infisicalProjectId: 'remote',
          environment: 'dev',
          path: '/',
          auth: { mode: 'machine', host }
        },
        fresh
      })
    const envHost = {
      domain: 'https://app.infisical.com',
      credentials: { INFISICAL_TOKEN: 'env-token' },
      environmentBacked: true
    }
    expect((await resolveProject('project-a', envHost)).resolvedEnv).toEqual({ DB: 'kept' })
    const inflight = resolveProject('project-a', envHost, true)
    await started.promise
    await resolveProject('project-b', {
      credentials: {},
      pinned: true,
      environmentBacked: false
    })
    pending.resolve()
    expect((await inflight).resolvedEnv).toEqual({ DB: 'kept' })
  })

  it('fails a required cached lookup closed after invalidation discards the value', async () => {
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let calls = 0
    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async () => null,
      infisicalBatchRunner: async (queries) => {
        calls += 1
        if (calls === 1) {
          started.resolve()
          await gate.promise
        }
        return {
          resolved: new Map(queries.map((query) => [query.name, 'secret'])),
          errors: new Map()
        }
      }
    })
    const binding: HostProjectSecretBinding = {
      projectId: 'proj',
      hostId: 'local',
      name: 'DB',
      value: { kind: 'infisical', secretKey: 'DB' },
      updatedAt: 1
    }
    const infisical = {
      infisicalProjectId: 'remote',
      environment: 'dev',
      path: '/',
      auth: {
        mode: 'machine' as const,
        host: {
          domain: 'https://app.infisical.com',
          credentials: { INFISICAL_TOKEN: 'env-token' },
          environmentBacked: true
        }
      }
    }
    const cold = resolver.resolve({
      projectId: 'proj',
      declarations: [{ name: 'DB', required: true }],
      bindings: [binding],
      infisical
    })
    await started.promise
    resolver.invalidate('proj')
    gate.resolve()
    expect((await cold).ready).toBe(false)

    await resolver.resolve({
      projectId: 'proj',
      declarations: [{ name: 'DB', required: false }],
      bindings: [binding],
      infisical
    })
    const cachedRequired = resolver.resolve({
      projectId: 'proj',
      declarations: [{ name: 'DB', required: true }],
      bindings: [binding],
      infisical
    })
    resolver.invalidate('proj')
    const cachedResult = await cachedRequired
    expect(cachedResult.resolvedEnv).toEqual({})
    expect(cachedResult.ready).toBe(false)
    expect(cachedResult.entries[0]?.required).toBe(true)
  })
})
