import { dirname } from 'node:path'
import { codexProfileLaunchFingerprint } from '../../../codex/structured/launch/codex-profile-thread-config'
import { CODEX_PROFILE_LAUNCH_FINGERPRINT_ENV } from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'

export { CODEX_PROFILE_LAUNCH_FINGERPRINT_ENV }

export async function verifyCodexProfileFork(
  env: Record<string, string> | undefined,
  checks: ReadonlyMap<string, string>,
  sequenced: boolean
): Promise<void> {
  const expected = env?.[CODEX_PROFILE_LAUNCH_FINGERPRINT_ENV]
  if (expected === undefined) {
    return
  }
  // Setup can change the settings after host preflight and its wrapper checks only file freshness.
  const [check] = checks
  if (!sequenced && checks.size === 1 && check) {
    const [file, profile] = check
    const actual = await codexProfileLaunchFingerprint(dirname(file), profile).catch(
      () => undefined
    )
    if (expected === actual) {
      return
    }
  }
  throw new Error(
    'Orca could not verify the prepared Codex profile settings. Try Continue in Terminal again.'
  )
}
