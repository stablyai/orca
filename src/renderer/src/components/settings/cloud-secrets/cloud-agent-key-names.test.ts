import { describe, expect, it, vi } from 'vitest'
import { filterCloudSecretList, isCloudAgentKey } from './cloud-agent-key-names'
import type { CloudSecretListModel } from './use-cloud-secrets'

const model = (status: 'ready' | 'loading'): CloudSecretListModel => ({
  list:
    status === 'ready'
      ? {
          status,
          value: [
            {
              scope: 'personal',
              name: 'ANTHROPIC_API_KEY',
              kind: 'agent_key',
              hint: null,
              updatedAt: 0,
              updatedBy: 'u'
            },
            {
              scope: 'personal',
              name: 'DATABASE_URL',
              kind: 'env',
              hint: null,
              updatedAt: 0,
              updatedBy: 'u'
            }
          ]
        }
      : { status },
  reload: vi.fn(),
  put: vi.fn(),
  remove: vi.fn(),
  batch: vi.fn()
})

describe('agent model keys on Orca Cloud', () => {
  it('are the control plane’s agent keys, plus credentials agents read stored as variables', () => {
    expect(isCloudAgentKey({ name: 'MY_GATEWAY_KEY', kind: 'agent_key' })).toBe(true)
    for (const name of [
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'AWS_ACCESS_KEY_ID',
      'GROQ_API_KEY'
    ]) {
      expect(isCloudAgentKey({ name, kind: 'env' })).toBe(true)
    }
    for (const name of ['DATABASE_URL', 'GITHUB_TOKEN', 'NODE_ENV']) {
      expect(isCloudAgentKey({ name, kind: 'env' })).toBe(false)
    }
  })

  it('split one list between the two pages', () => {
    const keys = filterCloudSecretList(model('ready'), isCloudAgentKey)
    const vars = filterCloudSecretList(model('ready'), (secret) => !isCloudAgentKey(secret))
    expect(keys.list.status === 'ready' && keys.list.value.map((s) => s.name)).toEqual([
      'ANTHROPIC_API_KEY'
    ])
    expect(vars.list.status === 'ready' && vars.list.value.map((s) => s.name)).toEqual([
      'DATABASE_URL'
    ])
    const loading = model('loading')
    expect(filterCloudSecretList(loading, isCloudAgentKey)).toBe(loading)
  })
})
