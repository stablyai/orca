// Whether agy is signed in, for a picture. It may start keychain helpers, so only an open picker or a
// generation loads and runs it.
import {
  AGY_HOST_SELECTION,
  privateAntigravityAccountsEnabled
} from '../antigravity/accounts/agy-account-selection'
import { ANTIGRAVITY_SIGN_IN_LIMIT_MS } from '../../shared/avatar-generation/avatar-generation-contract'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { agyCredentialPresence } from '../antigravity/login/agy-credential-presence'
import {
  agyHomeCanAuthWithoutGoogleLogin,
  agyHomeMayUseFileGateway
} from '../antigravity/login/agy-non-google-auth'
import { envHasGeminiApiKey, envValue } from '../antigravity/chat/antigravity-chat-credential'
import { antigravityUserHome } from '../antigravity/chat/antigravity-chat-user-skills'
import { agySignsInWithPersonalGoogle } from '../antigravity/acp/antigravity-host-acp'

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
  if (privateAntigravityAccountsEnabled() && (await AGY_HOST_SELECTION.atLaunch())) {
    return false
  }
  const signal = AbortSignal.timeout(ANTIGRAVITY_SIGN_IN_LIMIT_MS)
  return (await agyCredentialPresence(home, { env, signal })) === 'absent'
}

/** Slow or unknown counts as ready: a run then says for itself what is wrong. */
export async function antigravityAvatarSignIn(
  env: NodeJS.ProcessEnv = process.env
): Promise<'ready' | 'signed-out'> {
  const check = agySignedOut(env)
  return (await withTimeout(check, ANTIGRAVITY_SIGN_IN_LIMIT_MS, false)) ? 'signed-out' : 'ready'
}
