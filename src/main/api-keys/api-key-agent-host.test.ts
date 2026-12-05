import { afterEach, describe, expect, it } from 'vitest'
import { untranslated } from '../agent-secrets/agent-secret-caller'
import type { ApiKeyAgentDeps } from './api-key-agent'
import { loadApiKeyAgentDeps, setApiKeyAgentDepsLoader } from './api-key-agent-host'

afterEach(() => setApiKeyAgentDepsLoader(null))

describe('loadApiKeyAgentDeps', () => {
  it('has nothing on a host that installed no key vault, so key calls are refused there', async () => {
    expect(await loadApiKeyAgentDeps()).toBeNull()
  })

  it('returns what the Electron app installed', async () => {
    const deps: ApiKeyAgentDeps = {
      store: {
        list: async () => ({ ok: true, value: [] }),
        valueWithEntry: async () => ({ ok: false, reason: 'not-found' }),
        touch: async () => undefined,
        countUse: async () => ({ ok: false, reason: 'not-found' })
      },
      audit: { append: async () => true },
      decide: async () => ({ allowed: false, reason: 'declined' }),
      translate: untranslated,
      fetch: globalThis.fetch,
      now: () => 0,
      allowLoopbackHttp: false,
      rememberSecret: () => undefined
    }
    setApiKeyAgentDepsLoader(async () => deps)
    expect(await loadApiKeyAgentDeps()).toBe(deps)
  })
})
