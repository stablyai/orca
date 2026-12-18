import { expect, it } from 'vitest'
import type { ClaudeSession } from '../claude-structured-session-state'
import { applyClaudeMessageOptions } from './claude-structured-message-options'
import { refreshClaudeStructuredSessionOptions } from './claude-structured-session-options'

it('reapplies a held Ultracode pick on send after Claude reports it off', async () => {
  let ultracode = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this session supplies the state and controls used by message options and readback.
  const session = {
    connection: {
      closed: false,
      applyFlagSettings: async (settings: { ultracode?: boolean }) => {
        ultracode = settings.ultracode ?? ultracode
      },
      getSettings: async () => ({ applied: { effort: 'low', ultracode } })
    },
    options: new Map([['effort', 'low']]),
    appliedInputOptions: new Map([['effort', 'low']]),
    confirmedOptions: new Set(),
    reportedOptions: {},
    optionMutationSequence: 0,
    reportedModelMutation: 0
  } as unknown as ClaudeSession

  await applyClaudeMessageOptions(session, { effort: 'low', ultracode: 'true' }, undefined)
  expect(ultracode).toBe(true)

  ultracode = false
  await refreshClaudeStructuredSessionOptions(
    session,
    undefined,
    () => true,
    () => {}
  )

  await applyClaudeMessageOptions(session, { effort: 'low' }, undefined)
  expect(ultracode).toBe(true)
})
