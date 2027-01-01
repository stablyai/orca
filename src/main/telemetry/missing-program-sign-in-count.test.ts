import { expect, it, vi } from 'vitest'
import { WINDOWS_ONLY_AGENT_CLI_DIR } from '../codex-cli/windows-only-agent-cli'
import { codexLoginSpawnError } from '../codex-accounts/login/codex-login-spawn-error'
import { createSignInTracker } from './account-sign-in-telemetry'

const track = vi.hoisted(() => vi.fn())
vi.mock('./client', () => ({ track }))

// Else an Add that ends on a miss nobody can answer is counted by neither side.
it('leaves a miss to the window only when the window can get the program', async () => {
  const add = (error: Error) =>
    createSignInTracker('codex', () => [])
      .begin()
      .watch('copy_link', { getsMissingProgram: true }, () => Promise.reject(error))
      .catch(() => {})
  await add(codexLoginSpawnError('codex'))
  expect(track).not.toHaveBeenCalled()
  await add(codexLoginSpawnError(`${WINDOWS_ONLY_AGENT_CLI_DIR}/codex`))
  expect(track).toHaveBeenCalledWith(
    'account_sign_in_result',
    expect.objectContaining({ result: 'error', reason: 'cli_missing' })
  )
})
