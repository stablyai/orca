import { expect, it } from 'vitest'
import { acpRefusedModelIsGone } from '../session/start/acp-session-reopen-failure'
import { AcpAgentError } from '../transport/acp-errors'
import { OMP_ACP_DIALECT } from './omp-dialect'

it('keeps the saved session when OMP cannot restore its model', () => {
  // session/load fails closed while the saved model's provider is signed out;
  // replacing the session here loses it for good once the user signs back in.
  const signedOut = new AcpAgentError(-32603, 'Internal error', {
    details: 'Could not restore model anthropic/claude-opus-5-5'
  })
  expect(OMP_ACP_DIALECT.reopenRefusedModel?.(signedOut)).toBe('anthropic/claude-opus-5-5')

  const other = new AcpAgentError(-32603, 'Internal error', {
    details: 'session file is corrupt'
  })
  expect(OMP_ACP_DIALECT.reopenRefusedModel?.(other)).toBeUndefined()

  // The same error names a renamed or removed model; only then may the replacement stand, which
  // the replacement session's list proves by naming other models from the signed-in provider.
  const saved = 'anthropic/claude-opus-5-5'
  expect(acpRefusedModelIsGone(saved, ['openai/gpt-5'])).toBe(false)
  expect(acpRefusedModelIsGone(saved, [])).toBe(false)
  expect(acpRefusedModelIsGone(saved, ['anthropic/claude-sonnet-5'])).toBe(true)
  expect(acpRefusedModelIsGone(saved, ['anthropic/claude-opus-5-5'])).toBe(false)
  expect(acpRefusedModelIsGone(`${saved}:high`, ['anthropic/claude-opus-5-5'])).toBe(false)
  expect(acpRefusedModelIsGone(saved, ['anthropic/claude-opus-5-5:high'])).toBe(false)
})
