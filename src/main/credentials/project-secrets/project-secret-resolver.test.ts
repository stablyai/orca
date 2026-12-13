import { describe, expect, it } from 'vitest'
import {
  summarizeSecretBinding,
  type HostProjectSecretBinding
} from '../../../shared/project/secrets/project-secret-types'
import { ProjectSecretResolver } from './project-secret-resolver'

describe('ProjectSecretResolver', () => {
  it('resolves host vault, AWS Secrets Manager (deduped JSON keys), and batched 1Password with caching', async () => {
    let awsCalls = 0
    let opBatchCalls = 0

    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async (ref) => (ref === 'vault:db' ? 'postgres://local' : null),
      awsFetchSecretString: async ({ secretId }) => {
        awsCalls += 1
        expect(secretId).toBe('prod/acme/app')
        return JSON.stringify({ STRIPE_KEY: 'sk_live_123', WEBHOOK_SECRET: 'whsec_456' })
      },
      onePasswordBatchRunner: async (queries) => {
        opBatchCalls += 1
        const resolved = new Map<string, string>()
        for (const q of queries) {
          resolved.set(q.name, `resolved:${q.reference}`)
        }
        return { resolved, errors: new Map() }
      }
    })

    const declarations = [
      { name: 'DATABASE_URL', required: true },
      { name: 'STRIPE_KEY', required: true },
      { name: 'WEBHOOK_SECRET', required: true },
      { name: 'NPM_TOKEN', required: true },
      { name: 'SENTRY_TOKEN', required: true }
    ]

    const bindings: HostProjectSecretBinding[] = [
      {
        projectId: 'proj_1',
        hostId: 'local',
        name: 'DATABASE_URL',
        value: { kind: 'host-vault', sealedRef: 'vault:db' },
        updatedAt: 100
      },
      {
        projectId: 'proj_1',
        hostId: 'local',
        name: 'STRIPE_KEY',
        value: { kind: 'aws-secrets-manager', secretId: 'prod/acme/app', jsonKey: 'STRIPE_KEY' },
        updatedAt: 100
      },
      {
        projectId: 'proj_1',
        hostId: 'local',
        name: 'WEBHOOK_SECRET',
        value: {
          kind: 'aws-secrets-manager',
          secretId: 'prod/acme/app',
          jsonKey: 'WEBHOOK_SECRET'
        },
        updatedAt: 100
      },
      {
        projectId: 'proj_1',
        hostId: 'local',
        name: 'NPM_TOKEN',
        value: { kind: 'onepassword', reference: 'op://Eng/npm/token' },
        updatedAt: 100
      },
      {
        projectId: 'proj_1',
        hostId: 'local',
        name: 'SENTRY_TOKEN',
        value: { kind: 'onepassword', reference: 'op://Eng/sentry/token' },
        updatedAt: 100
      }
    ]

    const first = await resolver.resolve({ projectId: 'proj_1', declarations, bindings })
    expect(first.ready).toBe(true)
    expect(first.resolvedEnv).toEqual({
      DATABASE_URL: 'postgres://local',
      STRIPE_KEY: 'sk_live_123',
      WEBHOOK_SECRET: 'whsec_456',
      NPM_TOKEN: 'resolved:op://Eng/npm/token',
      SENTRY_TOKEN: 'resolved:op://Eng/sentry/token'
    })
    // Multiple keys from one AWS secret = 1 fetch; multiple 1Password refs = 1 batch call.
    expect(awsCalls).toBe(1)
    expect(opBatchCalls).toBe(1)

    // Second call uses cache; invalidate forces refresh.
    await resolver.resolve({ projectId: 'proj_1', declarations, bindings })
    expect(awsCalls).toBe(1)
    expect(opBatchCalls).toBe(1)

    resolver.invalidate('proj_1')
    await resolver.resolve({ projectId: 'proj_1', declarations, bindings })
    expect(awsCalls).toBe(2)
    expect(opBatchCalls).toBe(2)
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

  it('shares one 1Password run between concurrent cold resolves of the same secrets', async () => {
    let opBatchCalls = 0
    const { promise: gate, resolve: release } = Promise.withResolvers<void>()
    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async () => null,
      onePasswordBatchRunner: async (queries) => {
        opBatchCalls += 1
        await gate
        return {
          resolved: new Map(queries.map((q) => [q.name, `resolved:${q.reference}`])),
          errors: new Map()
        }
      }
    })
    const binding: HostProjectSecretBinding = {
      projectId: 'proj_op',
      hostId: 'local',
      name: 'NPM_TOKEN',
      value: { kind: 'onepassword', reference: 'op://Eng/npm/token' },
      updatedAt: 1
    }
    const args = {
      projectId: 'proj_op',
      declarations: [{ name: 'NPM_TOKEN', required: true }],
      bindings: [binding]
    }

    const first = resolver.resolve(args)
    const second = resolver.resolve(args)
    // A fresh resolve skips the shared run, even while it is still in flight.
    const fresh = resolver.resolve({ ...args, fresh: true })
    release()
    const [a, b] = await Promise.all([first, second, fresh])

    expect(opBatchCalls).toBe(2)
    expect(a.resolvedEnv).toEqual({ NPM_TOKEN: 'resolved:op://Eng/npm/token' })
    expect(b).toEqual(a)
    expect(b.resolvedEnv).not.toBe(a.resolvedEnv)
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
})
