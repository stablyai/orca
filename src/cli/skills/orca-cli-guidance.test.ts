import { describe, expect, it } from 'vitest'
import { AGENT_CONVERSATION_COMMAND_SPECS } from '../specs/agent-conversations'
import { AGENT_LAUNCH_COMMAND_SPECS } from '../specs/agent-launch'
import { BUNDLED_SKILL_GUIDES } from './bundled-skill-guides'

describe('orca-cli cross-host discovery and CLI guidance', () => {
  it('triggers on orca_session_id: and points agents to orchestration send/worker-start --on <server>', () => {
    const guide = BUNDLED_SKILL_GUIDES.find((entry) => entry.name === 'orca-cli')
    expect(guide).toBeDefined()
    expect(guide?.description).toContain('orca_session_id:')
    expect(guide?.markdown).toContain('orchestration send --on <server>')
    expect(guide?.markdown).toContain('orchestration worker-start --on <server>')
  })

  it('guides agents away from agent send toward orchestration send --on <server>', () => {
    const sendSpec = AGENT_CONVERSATION_COMMAND_SPECS.find(
      (spec) => spec.path.join(' ') === 'agent send'
    )
    expect(sendSpec).toBeDefined()
    const notes = (sendSpec?.notes ?? []).join('\n')
    expect(notes).toContain('orca orchestration send')
    expect(notes).toContain('--on <server>')
  })

  it('points agent launch callers to orchestration worker-start --on <server>', () => {
    const launchSpec = AGENT_LAUNCH_COMMAND_SPECS.find(
      (spec) => spec.path.join(' ') === 'agent launch'
    )
    expect(launchSpec).toBeDefined()
    expect((launchSpec?.notes ?? []).join('\n')).toContain(
      'orca orchestration worker-start --on <server>'
    )
  })
})
