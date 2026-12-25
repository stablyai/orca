import { describe, expect, it } from 'vitest'
import { ORCHESTRATION_COMMAND_SPECS } from '../../specs/orchestration'
import { refuseConflictingSessionCallerFlags } from './session-caller-flags'

const env = { ORCA_AGENT_SESSION_ID: '4a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37' }
const spec = (name: string) =>
  ORCHESTRATION_COMMAND_SPECS.find((entry) => entry.path.join(' ') === `orchestration ${name}`)
const refuse = (command: string, from: string) => () =>
  refuseConflictingSessionCallerFlags(spec(command), new Map([['from', from]]), env)

describe("a session's caller flags", () => {
  it("lets a session's send go as its background job's wake", () => {
    expect(refuse('send', 'orca:background-tasks')).not.toThrow()
    expect(refuse('send', 'orca-bg-wake')).not.toThrow()
  })

  it('refuses a session taking an automation sender name, for send and elsewhere', () => {
    expect(refuse('send', 'automation:nightly-etl')).toThrow(/would act as a different caller/)
    expect(refuse('run-create', 'automation:nightly-etl')).toThrow(
      /would act as a different caller/
    )
  })

  it('still refuses any other caller name, and the wake name on other commands', () => {
    expect(refuse('send', 'term_other')).toThrow(/would act as a different caller/)
    expect(refuse('run-create', 'orca:background-tasks')).toThrow(/would act as a different caller/)
  })
})
