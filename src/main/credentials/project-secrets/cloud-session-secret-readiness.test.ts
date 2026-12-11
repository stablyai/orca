import { describe, expect, it } from 'vitest'
import { cloudSessionSecretNames, withCloudSessionNames } from './cloud-session-secret-readiness'

const missing = (name: string, required = true) => ({
  name,
  required,
  status: 'missing-binding' as const,
  error: `No secret binding configured on this host for "${name}"`
})

describe('withCloudSessionNames', () => {
  it('counts a name the Cloud session env holds as provided, without touching values', () => {
    const result = withCloudSessionNames(
      { ready: false, resolvedEnv: {}, entries: [missing('API_KEY'), missing('DB_URL')] },
      new Set(['API_KEY'])
    )
    expect(result.entries[0]).toEqual({
      name: 'API_KEY',
      required: true,
      status: 'resolved',
      providerKind: 'host-env'
    })
    expect(result.entries[1]?.status).toBe('missing-binding')
    expect(result.ready).toBe(false)
    expect(result.resolvedEnv).toEqual({})
  })

  it('is ready once every required name is in the session env', () => {
    const result = withCloudSessionNames(
      { ready: false, entries: [missing('API_KEY'), missing('OPTIONAL', false)] },
      new Set(['API_KEY'])
    )
    expect(result.ready).toBe(true)
  })

  it('leaves a failed resolution failed', () => {
    const failed = {
      name: 'API_KEY',
      required: true,
      status: 'resolution-failed' as const,
      providerKind: 'onepassword' as const
    }
    const result = withCloudSessionNames({ ready: false, entries: [failed] }, new Set(['API_KEY']))
    expect(result.entries[0]).toBe(failed)
  })
})

describe('cloudSessionSecretNames', () => {
  it('reads nothing off a Cloud workspace', async () => {
    expect((await cloudSessionSecretNames({})).size).toBe(0)
  })
})
