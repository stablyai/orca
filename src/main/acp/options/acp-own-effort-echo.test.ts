import { describe, expect, it } from 'vitest'
import { DSH_ACP_DIALECT } from '../acp-dialects/dsh-dialect'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { applyAcpSessionOption } from './acp-session-option-write'
import { AcpStructuredOptions } from './acp-structured-options'

const effort = (current: string): SessionConfigOption[] => [
  {
    id: 'reasoning_effort',
    name: 'Reasoning effort',
    category: 'thought_level',
    type: 'select',
    currentValue: current,
    options: [
      { value: 'low', name: 'Low' },
      { value: 'high', name: 'High' }
    ]
  }
]

describe('own effort write echo', () => {
  it('keeps the launch-applied model when the agent echoes Orca’s own effort change', async () => {
    const options = new AcpStructuredOptions(DSH_ACP_DIALECT)
    options.adoptSession({ configOptions: effort('low') }, 'new')
    options.adoptLaunchModel('auto')
    const connection = {
      setConfigOption: async (_id: string, value: string) => ({ configOptions: effort(value) }),
      setModel: async () => ({})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option write reads only spec, options and connection.
    const session = { spec: acpLaunchSpecFor('dsh')!, options, connection } as never
    await applyAcpSessionOption(
      session,
      { key: 'effort', value: 'high' },
      { agent: 'dsh', timeoutMs: 5_000 }
    )
    expect(options.appliedInput.get('model')).toBe('auto')
    expect(options.appliedInput.get('effort')).toBe('high')
  })
})
