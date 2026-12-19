import { expect, it } from 'vitest'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { OPENCODE_REACTIVE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { acpTurnModelGuard, assertAcpConfirmedOpenCodeMode } from './acp-model-confirmation'

function session(currentMode: string): Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these assertions narrow the fake to the spec/options fields under test.
  return {
    spec: { dialect: OPENCODE_REACTIVE_ACP_DIALECT },
    options: { read: () => ({ current: { openCodeAgents: { currentValue: currentMode } } }) },
    turns: undefined
  } as unknown as Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>
}

it('requires a selected custom OpenCode agent to remain active through dispatch', () => {
  const selected = 'opencode:reviewer'
  expect(() => assertAcpConfirmedOpenCodeMode(session(selected), selected)).not.toThrow()
  expect(() => assertAcpConfirmedOpenCodeMode(session('default'), selected)).toThrow(
    'selected OpenCode agent could not be confirmed'
  )
  const guard = acpTurnModelGuard(session('default'), undefined, selected)
  expect(guard.rejectBeforeStart).toBeDefined()
  expect(guard.rejectBeforeStart?.()).toMatchObject({ kind: 'providerRejected' })
})
