import { GoogleAuth } from 'google-auth-library'
import { FCM_SCOPE } from './fcm-client.js'

// For the push edge: this account's token for sending through FCM and nothing else, with its expiry.
export function createFcmTokenGrant(): () => Promise<{ token: string; expiresAt: number }> {
  const auth = new GoogleAuth({ scopes: [FCM_SCOPE] })
  return async () => {
    const client = await auth.getClient()
    const { token } = await client.getAccessToken()
    const expiresAt = client.credentials.expiry_date
    if (!token || !expiresAt) {
      throw new Error('fcm_access_token_unavailable')
    }
    return { token, expiresAt }
  }
}

// GoogleAuth handles metadata credentials on Cloud Run and GOOGLE_APPLICATION_CREDENTIALS locally, including cache/refresh.
export function createFcmAccessTokenProvider(): (options?: {
  forceRefresh?: boolean
}) => Promise<string> {
  const auth = new GoogleAuth({ scopes: [FCM_SCOPE] })
  return async (options) => {
    const client = await auth.getClient()
    if (options?.forceRefresh && 'credentials' in client && client.credentials) {
      client.credentials.access_token = null
      // Truthy expired timestamp so google-auth-library's isTokenExpiring() forces JWT token cache refresh.
      client.credentials.expiry_date = 1
    }
    const token = await client.getAccessToken()
    if (!token.token) {
      throw new Error('fcm_access_token_unavailable')
    }
    return token.token
  }
}
