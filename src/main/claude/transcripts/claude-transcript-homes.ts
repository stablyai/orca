import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { readyClaudeProfileEnvironment } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'

/** Recorded homes need neither a login-shell capture nor a profile scan. */
export async function* claudeTranscriptHomes(
  recorded: readonly string[],
  purpose: 'recovery' | 'fork',
  signal?: AbortSignal
): AsyncGenerator<string> {
  const seen = new Set(recorded)
  yield* seen
  const profile = await waitForPromiseWithSignal(readyClaudeProfileEnvironment(), signal)
  if (!profile) {
    return
  }
  // Recovery probes the default before a strict scan. Forks prefer existing profile copies.
  const system = profile.systemDefaultHome()
  if (purpose === 'recovery' && !seen.has(system)) {
    seen.add(system)
    yield system
  }
  const homes = await waitForPromiseWithSignal(
    profile.accountHomesAsync({ strictErrors: purpose === 'recovery' }),
    signal
  )
  for (const home of [...homes, system]) {
    if (!seen.has(home)) {
      seen.add(home)
      yield home
    }
  }
}
