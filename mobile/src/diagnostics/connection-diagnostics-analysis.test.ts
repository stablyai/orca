import { afterEach, describe, expect, it } from 'vitest'
import { activateMobileUiLocale, type Translate } from '../i18n/mobile-i18n'
import { diagnoseConnection } from './connection-diagnostics-analysis'
import { buildConnectionDiagnosticsReport } from './connection-diagnostics-report'
import { formatEndpoint, unreachableHostDetail } from './host-reachability'

const enT: Translate = (_key, fallback, options) =>
  options
    ? fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options[name] ?? ''))
    : fallback

const taggedTranslate: Translate = (key, _fallback, options) => {
  const args = options
    ? Object.entries(options)
        .map(([name, value]) => `${name}=${String(value)}`)
        .join(',')
    : ''
  return args ? `[${key}:${args}]` : `[${key}]`
}

afterEach(async () => {
  await activateMobileUiLocale('en')
})

describe('connection diagnostics localization', () => {
  it('translates diagnoses in place while keeping English output byte-identical', () => {
    const healthyArgs = {
      endpoint: 'wss://100.64.0.1:443',
      state: 'connected' as const,
      activePath: 'tailscale' as const,
      entries: []
    }
    expect(diagnoseConnection(healthyArgs, enT)).toEqual({
      likelyCause: 'Connection is healthy via Tailscale/direct.',
      nextStep: 'No action needed.',
      reportability: 'none'
    })
    expect(diagnoseConnection(healthyArgs, taggedTranslate)).toEqual({
      likelyCause:
        '[diagnostics.analysis.healthyViaPath:path=[diagnostics.analysis.pathTailscaleDirect]]',
      nextStep: '[diagnostics.analysis.noActionNeeded]',
      reportability: 'none'
    })

    const staleOfflineArgs = {
      endpoint: 'wss://192.168.1.5:8765',
      state: 'reconnecting' as const,
      entries: [
        {
          id: 'e1',
          ts: 1000,
          level: 'error' as const,
          code: 'relay-dial-failed' as const,
          path: 'relay' as const,
          relayCloseCode: 4404,
          message: 'relay dial failed'
        },
        {
          id: 'e2',
          ts: 2000,
          level: 'info' as const,
          code: 'network-changed' as const,
          message: 'network changed'
        }
      ]
    }
    expect(diagnoseConnection(staleOfflineArgs, enT)).toEqual({
      likelyCause:
        'Before the last network change: Relay answered, but the desktop is not connected to it (close code 4404, host offline).',
      nextStep: 'Check the desktop is awake, Orca is running, and it is signed in to Orca Cloud.',
      reportability: 'none'
    })
    expect(diagnoseConnection(staleOfflineArgs, taggedTranslate)).toEqual({
      likelyCause:
        '[diagnostics.analysis.beforeBoundary:boundary=[diagnostics.analysis.boundaryNetworkChanged],likelyCause=[diagnostics.analysis.relayHostOffline:code=4404]]',
      nextStep: '[diagnostics.analysis.relayHostOfflineNextStep]',
      reportability: 'none'
    })
  })

  it('keeps copied diagnostics reports in English while zh-Hant is active and preserves host-reachability English output', async () => {
    await activateMobileUiLocale('zh-Hant')

    const report = buildConnectionDiagnosticsReport({
      hostName: 'Mac',
      endpoint: 'not-a-url',
      state: 'connected',
      reconnectAttempts: 0,
      lastConnectedAt: null,
      platform: 'ios',
      appVersion: '1.0.0',
      entries: [],
      bridgeProtocolVersion: 1,
      nowMs: 0
    })
    expect(report).toContain('Endpoint: invalid endpoint')
    expect(report).toContain('Likely cause: Connection is healthy.')
    expect(report).toContain('Next step: No action needed.')

    expect(formatEndpoint('not-a-url')).toBe('invalid endpoint')
    await activateMobileUiLocale('en')
    expect(unreachableHostDetail('wss://100.64.0.1:443')).toBe(
      'Cannot reach 100.64.0.1 — check Tailscale'
    )
    expect(unreachableHostDetail('not-a-url')).toBe('Cannot reach invalid endpoint')
  })
})
