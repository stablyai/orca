import { describe, expect, it } from 'vitest'
import zhHant from '../i18n/locales/zh-Hant.json'
import type { Translate } from '../i18n/mobile-i18n'
import { diagnoseConnection } from './connection-diagnostics-analysis'
import { buildConnectionDiagnosticsReport } from './connection-diagnostics-report'
import { formatEndpoint, unreachableHostDetail } from './host-reachability'

function lookup(catalog: Record<string, unknown>, key: string): string | undefined {
  let cursor: unknown = catalog
  for (const part of key.split('.')) {
    if (!cursor || typeof cursor !== 'object') {
      return undefined
    }
    cursor = (cursor as Record<string, unknown>)[part]
  }
  return typeof cursor === 'string' ? cursor : undefined
}

function createCatalogTranslator(catalog: Record<string, unknown>): Translate {
  return (key, fallback, options) => {
    const raw = lookup(catalog, key) ?? fallback
    return raw.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? ''))
  }
}

const enT = createCatalogTranslator({})
const zhT = createCatalogTranslator(zhHant)

describe('connection diagnostics localization (P1b-1)', () => {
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
    expect(diagnoseConnection(healthyArgs, zhT)).toEqual({
      likelyCause: '連線狀態正常（透過 Tailscale／直接連線）。',
      nextStep: '無需採取任何動作。',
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
    expect(diagnoseConnection(staleOfflineArgs, zhT)).toEqual({
      likelyCause:
        '在上次網路變更之前：Relay 已回應，但電腦尚未連線至 Relay（關閉代碼 4404，主機離線）。',
      nextStep: '請確認電腦處於喚醒狀態、Orca 正在執行，且已登入 Orca Cloud。',
      reportability: 'none'
    })
  })

  it('keeps copied diagnostics reports in English and preserves host-reachability English output', () => {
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
    expect(unreachableHostDetail('wss://100.64.0.1:443')).toBe(
      'Cannot reach 100.64.0.1 — check Tailscale'
    )
    expect(unreachableHostDetail('not-a-url')).toBe('Cannot reach invalid endpoint')
  })
})
