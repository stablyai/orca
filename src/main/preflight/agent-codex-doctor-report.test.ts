import { describe, expect, it } from 'vitest'
import { parseCodexConnectionChecks } from './agent-codex-doctor-report'

describe('Codex network-only doctor report', () => {
  it.each([
    '{"network.provider_reachability":{"status":"ok","details":{"endpoint":"private"}},"network.websocket_reachability":{"status":"fail"},"auth.credentials":{"status":"ok"}}',
    '[{"id":"network.provider_reachability","status":"ok","details":{"endpoint":"private"}},{"id":"network.websocket_reachability","status":"fail"},{"id":"auth.credentials","status":"ok"}]'
  ])('reports reachability without passing through account or endpoint details', (checks) => {
    expect(parseCodexConnectionChecks(`{"checks":${checks}}`)).toEqual({
      http: 'passed',
      websocket: 'failed'
    })
  })

  it('leaves an unreported transport unverified', () => {
    expect(
      parseCodexConnectionChecks(
        '{"checks":{"network.provider_reachability":{"status":"warning"}}}'
      )
    ).toEqual({ http: 'warning', websocket: 'not-checked' })
    expect(parseCodexConnectionChecks('{"checks":{"auth.credentials":{"status":"ok"}}}')).toBeNull()
  })
})
