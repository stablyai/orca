import { describe, expect, it } from 'vitest'
import { SettingsUpdate } from '#shared/rpc-contract/client-ui/client-settings-params'
import type { CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import { initialCustomAcpAgentFormState, parseCustomAcpAgentForm } from './custom-acp-agent-form'

const t = (_k: string, fallback?: string) => fallback ?? _k

describe('parseCustomAcpAgentForm', () => {
  it('accepts name-only edits when initial.registry has future keys and keeps strict RPC output', () => {
    const base: CustomAcpAgentConfig = {
      id: 'myagent',
      name: 'My Agent',
      command: 'test',
      args: []
    }
    const reg = { id: 'reg', version: '1.0', distribution: 'npx' as const }
    const initial: CustomAcpAgentConfig = Object.assign(
      {
        ...base,
        permissionModes: Object.assign({ ask: 'ask' }, { futurePerm: true }),
        registry: Object.assign({ ...reg }, { futureReg: 'v2' })
      },
      { future: true }
    )
    const form = { ...initialCustomAcpAgentFormState(initial), name: 'Renamed' }
    const res = parseCustomAcpAgentForm(form, 'myagent', [], t, 'linux', initial)
    expect(res).toEqual({
      ok: true,
      data: { ...base, name: 'Renamed', permissionModes: { ask: 'ask' }, registry: reg }
    })
    expect(res.ok && SettingsUpdate.safeParse({ customAcpAgents: [res.data] }).success).toBe(true)
    const changed = parseCustomAcpAgentForm(
      { ...form, command: 'other' },
      'myagent',
      [],
      t,
      'linux',
      initial
    )
    expect(changed.ok && changed.data.registry).toBeUndefined()
  })
})
