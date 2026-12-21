import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { resolveClineSessionsDir } from './session-scanner-cline-paths'

afterEach(() => {
  vi.unstubAllEnvs()
})

it('resolves CLINE_SESSION_DATA_DIR > CLINE_DATA_DIR > CLINE_DIR, skipping relative overrides', () => {
  const clineDir = join(tmpdir(), 'cline-dir')
  vi.stubEnv('CLINE_DIR', clineDir)
  vi.stubEnv('CLINE_DATA_DIR', 'relative/data')
  vi.stubEnv('CLINE_SESSION_DATA_DIR', 'relative/sessions')
  expect(resolveClineSessionsDir()).toBe(join(clineDir, 'data', 'sessions'))

  const dataDir = join(tmpdir(), 'cline-data')
  vi.stubEnv('CLINE_DATA_DIR', dataDir)
  expect(resolveClineSessionsDir()).toBe(join(dataDir, 'sessions'))

  const sessionsDir = join(tmpdir(), 'cline-sessions')
  vi.stubEnv('CLINE_SESSION_DATA_DIR', sessionsDir)
  expect(resolveClineSessionsDir()).toBe(sessionsDir)
})
