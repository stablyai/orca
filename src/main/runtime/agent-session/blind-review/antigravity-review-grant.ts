import { readFetchResponseJsonWithinLimit } from '../../../../shared/network/fetch-response-body'
import { BLIND_REVIEW_TIMEOUT_MS } from '../../../../shared/rpc-contract/agent-blind-review-params'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { antigravitySignInHoldsNativeLogin } from '../../../antigravity/antigravity-chat-sign-in'
import { getAntigravityAccountVaultPath } from '../../../antigravity/native-account-host'
import { createEncryptedAntigravityAccountStore } from '../../../antigravity/native-account-store'
import { readAntigravityPosixCredential } from '../../../antigravity/native-credential-backend'
import {
  readGoogleIdentityClaims,
  type AntigravityNativeCredential
} from '../../../antigravity/native-credential-codec'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { getMainHttpClient, type MainHttpClient } from '../../../network/http-client'

export function reviewAccessGrant(credential: AntigravityNativeCredential | null): string {
  if (
    !credential?.accessToken ||
    credential.authMethod !== 'consumer' ||
    credential.unified ||
    !credential.accessTokenExpiresAt ||
    credential.accessTokenExpiresAt <= Date.now() + BLIND_REVIEW_TIMEOUT_MS
  ) {
    throw new Error('A current personal Google login is required.')
  }
  return JSON.stringify({
    auth_method: 'consumer',
    token: {
      access_token: credential.accessToken,
      token_type: 'Bearer',
      expiry: new Date(credential.accessTokenExpiresAt).toISOString()
    }
  })
}

type ReviewSelection = { id: string; subject: string } | null

type ReviewGrantSource = {
  selection: () => Promise<ReviewSelection>
  credential: () => Promise<AntigravityNativeCredential | null>
  http: Pick<MainHttpClient, 'fetch'>
  revision: () => number
}

// agy's local email can name a login, but cannot prove who owns this exact sandbox grant.
async function verifyReviewGrant(
  http: ReviewGrantSource['http'],
  token: string,
  subject: string,
  signal: AbortSignal
) {
  const response = await http.fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  })
  if (!response.ok) {
    await cancelUnreadResponseBody(response)
    throw new Error('Unconfirmed Antigravity account.')
  }
  const claims = await readFetchResponseJsonWithinLimit<unknown>(response, 16 * 1024)
  if (readGoogleIdentityClaims(claims)?.subject !== subject) {
    throw new Error('Antigravity account mismatch.')
  }
}

export async function captureReviewGrant(source: ReviewGrantSource, signal: AbortSignal) {
  signal.throwIfAborted()
  const revision = source.revision()
  const selected = await source.selection()
  signal.throwIfAborted()
  const credential = await source.credential()
  if (!credential) {
    throw new Error('No current Antigravity login.')
  }
  const login = reviewAccessGrant(credential)
  signal.throwIfAborted()
  if (selected) {
    await verifyReviewGrant(source.http, credential.accessToken, selected.subject, signal)
  }
  const checkAccount = async () => {
    signal.throwIfAborted()
    const current = await source.credential()
    const choice = await source.selection()
    signal.throwIfAborted()
    if (
      source.revision() !== revision ||
      choice?.id !== selected?.id ||
      choice?.subject !== selected?.subject ||
      reviewAccessGrant(current) !== login
    ) {
      throw new Error('Antigravity account changed.')
    }
  }
  await checkAccount()
  return { login, checkAccount }
}

export function captureHostReviewGrant(home: string, signal: AbortSignal) {
  // Read the encrypted vault directly. Ordinary launch preparation may restore or adopt a login.
  const vault = createEncryptedAntigravityAccountStore(getAntigravityAccountVaultPath())
  return captureReviewGrant(
    {
      credential: () => readAntigravityPosixCredential(home),
      http: getMainHttpClient(),
      revision: () => AGY_HOST_SELECTION.choiceRevision,
      async selection() {
        const { selectedAccountId, accounts, pendingAutomaticSelection } = await vault.read()
        const cached = AGY_HOST_SELECTION.current()
        if (
          antigravitySignInHoldsNativeLogin() ||
          pendingAutomaticSelection ||
          (cached !== null && cached !== (selectedAccountId ?? ''))
        ) {
          throw new Error('Antigravity selection is changing.')
        }
        if (selectedAccountId === null) {
          return null
        }
        const account = accounts.find(({ id }) => id === selectedAccountId)
        if (!account?.subject || account.authMethod !== 'consumer') {
          throw new Error('A verified personal account is required.')
        }
        return { id: selectedAccountId, subject: account.subject }
      }
    },
    signal
  )
}
