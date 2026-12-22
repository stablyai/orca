// Whether agy is signed in, for a picture. It may start keychain helpers, so only an open picker or a
// generation loads and runs it.
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { agyCredentialPresence } from '../antigravity/agy-credential-presence'
import {
  agyHomeCanAuthWithoutGoogleLogin,
  agyHomeMayUseFileGateway
} from '../antigravity/agy-non-google-auth'
import { envHasGeminiApiKey, envValue } from '../antigravity/antigravity-chat-credential'
import { antigravityUserHome } from '../antigravity/antigravity-chat-user-skills'
import { agySignsInWithPersonalGoogle } from '../antigravity/antigravity-host-acp'

// A sign-in check slower than this counts as unknown, so it can't hold up the picker.
const AGY_LOGIN_CHECK_TIMEOUT_MS = 3_000

// These move agy's folders or carry a token, so agy may be signed in where Orca doesn't look.
const AGY_LOGIN_ELSEWHERE = [
  'ANTIGRAVITY_GEMINI_DIR',
  'ANTIGRAVITY_APP_DATA_DIR',
  'ANTIGRAVITY_CONFIG_REL_DIR',
  'JETSKI_APP_DATA_DIR',
  'JETSKI_OAUTH_TOKEN'
]

/** Only when agy could do nothing but open Google's sign-in page; anything unreadable is not that. */
async function agySignedOut(env: NodeJS.ProcessEnv): Promise<boolean> {
  if (envHasGeminiApiKey(env) || AGY_LOGIN_ELSEWHERE.some((name) => envValue(env, name)?.trim())) {
    return false
  }
  const home = antigravityUserHome(env)
  const [google, otherAuth, gateway] = await Promise.all([
    agySignsInWithPersonalGoogle(home),
    agyHomeCanAuthWithoutGoogleLogin(home, env),
    agyHomeMayUseFileGateway(home, env)
  ])
  if (!google || otherAuth || gateway) {
    return false
  }
  const signal = AbortSignal.timeout(AGY_LOGIN_CHECK_TIMEOUT_MS)
  return (await agyCredentialPresence(home, { env, signal })) === 'absent'
}

/** Slow or unknown counts as ready: a run then says for itself what is wrong. */
export async function antigravityAvatarSignIn(
  env: NodeJS.ProcessEnv
): Promise<'ready' | 'signed-out'> {
  const check = agySignedOut(env)
  return (await withTimeout(check, AGY_LOGIN_CHECK_TIMEOUT_MS, false)) ? 'signed-out' : 'ready'
}
