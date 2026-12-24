import { expect, it } from 'vitest'
import {
  buildConnectionDiagnosticsReport,
  type ConnectionDiagnosticsReportInput
} from './connection-diagnostics-report'
import { submitConnectionDiagnostics } from './connection-diagnostics-submission'

it('keeps host and dial addresses on the phone while sending structured Relay evidence', async () => {
  const input: ConnectionDiagnosticsReportInput = {
    hostName: 'desk.local',
    endpoint: 'ws://10.2.3.4:7788',
    state: 'reconnecting',
    activePath: 'lan',
    pendingPath: 'relay',
    reconnectAttempts: 1,
    lastConnectedAt: null,
    appVersion: '1.0.0',
    platform: 'android',
    bridgeProtocolVersion: 1,
    entries: [
      {
        id: 'gateway',
        ts: 1,
        level: 'info',
        path: 'fallback',
        code: 'direct-dial',
        message: 'Opening WebSocket',
        detail: 'gateway.invalid:8443'
      },
      {
        id: 'failure',
        ts: 2,
        level: 'error',
        path: 'relay',
        code: 'relay-session-failed',
        relayOriginKind: 'cell',
        relayCloseCode: 1006,
        message: 'Relay failed on [fd00::5]:9955',
        detail: 'previous peer: office.local'
      }
    ]
  }
  let body = ''
  const result = await submitConnectionDiagnostics(input, async (_url, request) => {
    body = String(request.body)
    return new Response(null, { status: 200 })
  })
  expect(result.ok).toBe(true)
  expect(body).not.toMatch(
    /desk\.local|10\.2\.3\.4|7788|gateway\.invalid|8443|fd00::5|9955|office\.local/
  )
  expect(body).toContain('direct-dial · fallback')
  expect(body).toContain('relay-session-failed · relay')
  expect(body).toContain('origin=cell close=1006')
  const local = buildConnectionDiagnosticsReport(input)
  expect(local).toContain('10.2.3.4:7788')
  expect(local).toContain('gateway.invalid:8443')
})
