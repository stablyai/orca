import { describe, expect, it } from 'vitest'
import { getProxyBypassRulesFromEnvironment } from '../../shared/network/network-proxy'
import { buildProxyApplyTarget } from './proxy-policy-resolution'

describe('buildProxyApplyTarget', () => {
  it('keeps NO_PROXY subdomain matching when handing env rules to Chromium', () => {
    const noProxy = getProxyBypassRulesFromEnvironment({
      NO_PROXY: 'corp.example,.svc.example,*.app.example:8443,10.0.0.0/8,127.0.0.1,[::1],*'
    })
    expect(
      buildProxyApplyTarget('env', 'http://proxy.example:3128', noProxy).result.proxyBypassRules
    ).toBe(
      'corp.example;*.corp.example;svc.example;*.svc.example;app.example:8443;*.app.example:8443;10.0.0.0/8;127.0.0.1;[::1];*'
    )
  })
})
