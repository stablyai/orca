import { sha256 } from '@noble/hashes/sha256'
import { encodeBase64Url } from '../transport/encryption/mobile-session-id-encoding'

export const ENTERPRISE_AUTH_ORIGIN = 'https://login.onorca.dev'
const REDIRECT_URI = 'orca://enterprise/auth'
const LOCAL_PROFILE = 'orca.enterprise.profile.v1'

export function isEnterpriseReturn(url: string): boolean {
  return url === REDIRECT_URI || url.startsWith(REDIRECT_URI + '?')
}

export function enterpriseCode(url: string, state: string): string {
  if (!isEnterpriseReturn(url) || url.includes('#')) {
    throw new Error('enterprise_callback_invalid')
  }
  const query = new URL(url).searchParams
  const codes = query.getAll('code')
  if (
    query.getAll('state').length !== 1 ||
    query.get('state') !== state ||
    query.has('error') ||
    codes.length !== 1 ||
    !codes[0]
  ) {
    throw new Error('enterprise_callback_invalid')
  }
  return codes[0]
}

export function checkSignInCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('enterprise_sign_in_cancelled')
  }
}

export async function authorizeEnterprise(ssoDomainHint?: string | null, signal?: AbortSignal) {
  const [browser, crypto, store] = await Promise.all([
    import('expo-web-browser'),
    import('expo-crypto'),
    import('expo-secure-store')
  ])
  checkSignInCancelled(signal)
  // The synchronous Expo helper can fall back to Math.random in development.
  const random = async () => encodeBase64Url(await crypto.getRandomBytesAsync(32))
  const [codeVerifier, state, nonce] = await Promise.all([random(), random(), random()])
  // A fresh local profile on every login would also create a new cloud profile.
  const existing = await store.getItemAsync(LOCAL_PROFILE)
  const localProfileId = existing ?? (await random())
  if (!existing) {
    await store.setItemAsync(LOCAL_PROFILE, localProfileId, {
      keychainAccessible: store.WHEN_UNLOCKED_THIS_DEVICE_ONLY
    })
  }
  checkSignInCancelled(signal)
  const query = new URLSearchParams({
    client_id: 'orca-mobile',
    response_type: 'code',
    scope: 'openid profile email offline_access',
    redirect_uri: REDIRECT_URI,
    state,
    nonce,
    local_profile_id: localProfileId,
    code_challenge_method: 'S256',
    code_challenge: encodeBase64Url(sha256(codeVerifier))
  })
  if (ssoDomainHint) {
    query.set('domain_hint', ssoDomainHint)
  }
  const dismiss = () => browser.dismissAuthSession()
  signal?.addEventListener('abort', dismiss)
  try {
    const result = await browser.openAuthSessionAsync(
      ENTERPRISE_AUTH_ORIGIN + '/v1/desktop/auth/authorize?' + query.toString(),
      REDIRECT_URI
    )
    checkSignInCancelled(signal)
    if (result.type !== 'success') {
      throw new Error('enterprise_sign_in_cancelled')
    }
    const code = enterpriseCode(result.url, state)
    return { code, codeVerifier, state, nonce, localProfileId, redirectUri: REDIRECT_URI }
  } finally {
    signal?.removeEventListener('abort', dismiss)
  }
}
