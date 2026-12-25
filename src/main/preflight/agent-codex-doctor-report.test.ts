import { describe, expect, it } from 'vitest'
import { parseCodexDoctorReport } from './agent-codex-doctor-report'

describe('Codex doctor report', () => {
  it.each([
    '{"auth.credentials":{"status":"fail"},"network.websocket_reachability":{"status":"ok"},"updates.status":{"status":"warning"}}',
    '[{"id":"auth.credentials","status":"fail"},{"id":"network.websocket_reachability","status":"ok"},{"id":"updates.status","status":"warning"}]'
  ])('keeps diagnostic results from both report schemas', (checks) => {
    expect(parseCodexDoctorReport(`{"codexVersion":"0.150.1","checks":${checks}}`)).toEqual({
      currentVersion: '0.150.1',
      checks: [
        { id: 'authentication', status: 'failed' },
        { id: 'websocket', status: 'ok' }
      ]
    })
  })
})
