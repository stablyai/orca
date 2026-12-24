import { describe, expect, it } from 'vitest'
import { shouldRecordProcessGoneCrash } from './process-gone-classification'

describe('shouldRecordProcessGoneCrash', () => {
  it('suppresses non-killed exits during app-shutdown', () => {
    expect(
      shouldRecordProcessGoneCrash({
        platform: 'linux',
        source: 'renderer',
        reason: 'launch-failed',
        exitCode: null,
        expectedTeardown: 'app-shutdown'
      })
    ).toBe(false)
  })

  it('suppresses launch-failed for recoverable Chromium child processes', () => {
    expect(
      shouldRecordProcessGoneCrash({
        platform: 'linux',
        source: 'child',
        processType: 'GPU',
        reason: 'launch-failed',
        exitCode: null,
        expectedTeardown: 'none'
      })
    ).toBe(false)
  })

  it('suppresses recoverable exits of V8 Proxy Resolver utility service', () => {
    expect(
      shouldRecordProcessGoneCrash({
        platform: 'linux',
        source: 'child',
        processType: 'Utility',
        serviceName: 'proxy_resolver.mojom.ProxyResolverFactory',
        reason: 'crashed',
        exitCode: null,
        expectedTeardown: 'none'
      })
    ).toBe(false)
  })
})
