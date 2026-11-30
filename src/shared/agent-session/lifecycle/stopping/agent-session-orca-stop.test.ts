import { describe, expect, it } from 'vitest'
import {
  AGENT_SESSION_ORCA_STOP_CAUSES,
  agentSessionOrcaStopRecord,
  readAgentSessionOrcaStop
} from './agent-session-orca-stop'

describe('orca stop record', () => {
  it('round-trips every cause and stores a reboot as a crash older builds still continue', () => {
    for (const cause of AGENT_SESSION_ORCA_STOP_CAUSES) {
      const stored = JSON.parse(JSON.stringify(agentSessionOrcaStopRecord(cause)))
      expect(readAgentSessionOrcaStop(stored)).toEqual({ cause })
    }
    expect(agentSessionOrcaStopRecord('reboot')).toEqual({ cause: 'crash', machineRestarted: true })
  })
})
