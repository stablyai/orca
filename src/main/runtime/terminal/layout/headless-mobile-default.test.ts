import { afterEach, expect, it, vi } from 'vitest'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrcaRuntimeService } from '../../orca-runtime'

afterEach(() => vi.unstubAllEnvs())

it('keeps headless desktop width by default and permits an explicit phone-width default', async () => {
  vi.stubEnv('ORCA_MOBILE_DEFAULT_DISPLAY_MODE', '')
  const defaultHost = new OrcaRuntimeService()
  await defaultHost.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  expect(defaultHost.getMobileDisplayMode('terminal')).toBe('desktop')
  defaultHost.setMobileDisplayMode('terminal', 'auto')
  expect(defaultHost.getMobileDisplayMode('terminal')).toBe('auto')
  expect(defaultHost.getMobileDisplayMode('other')).toBe('desktop')

  vi.stubEnv('ORCA_MOBILE_DEFAULT_DISPLAY_MODE', 'auto')
  const phoneHost = new OrcaRuntimeService()
  await phoneHost.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  expect(phoneHost.getMobileDisplayMode('terminal')).toBe('auto')
  phoneHost.setMobileDisplayMode('terminal', 'desktop')
  expect(phoneHost.getMobileDisplayMode('terminal')).toBe('desktop')
  expect(phoneHost.getMobileDisplayMode('other')).toBe('auto')
})
