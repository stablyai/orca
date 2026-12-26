import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent' },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: {},
  systemPreferences: {}
}))

import { API_KEYS_E2E_LOOPBACK_HTTP_ENV, liveApiKeyAgentDeps } from './api-key-agent-deps'

afterEach(() => {
  delete process.env[API_KEYS_E2E_LOOPBACK_HTTP_ENV]
})

describe('liveApiKeyAgentDeps', () => {
  it('never allows plain http outside an e2e build, whatever the env says', () => {
    expect(import.meta.env.MODE).not.toBe('e2e')
    process.env[API_KEYS_E2E_LOOPBACK_HTTP_ENV] = '1'
    expect(liveApiKeyAgentDeps().allowLoopbackHttp).toBe(false)
  })
})
