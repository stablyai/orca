import { expect, it } from 'vitest'
import type { AntigravityChatAuthDetection } from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import { nativeChatSignInNoticeView } from '../host-access/native-chat-sign-in-notice'
import {
  antigravityAuthFailureReason,
  antigravityChatAuthAlternatives,
  antigravityChatAuthMenuItems
} from './antigravity-chat-auth-choices'

const unchecked: AntigravityChatAuthDetection & {
  agySignIn: { version: 1; state: 'unknown' }
} = {
  method: 'gemini-api-key',
  googleSignIn: { personal: false, business: false },
  agySignIn: { version: 1, state: 'unknown' },
  apiKey: { available: true, source: 'saved' },
  adc: { available: false, project: null },
  liveChats: 0
}

it('marks the Google row "can’t check" in the sign-in method menu, never detected', () => {
  const google = antigravityChatAuthMenuItems(unchecked, true).find(
    (item) => item.method === 'oauth-personal'
  )
  expect(google).toMatchObject({ detected: false, unchecked: true })
})

it('never asks "Use your Google sign-in instead?" for a login it could not check', () => {
  expect(antigravityChatAuthAlternatives(unchecked)).not.toContainEqual({
    method: 'oauth-personal'
  })
})

it('never leads with "Antigravity isn\'t signed in." when the sign-out is unconfirmed', () => {
  expect(
    antigravityAuthFailureReason({
      failureKind: 'notSignedIn',
      text: 'Authentication required',
      signInUnconfirmed: true
    })
  ).toBeNull()
  // Definitive absence still has its own wording.
  expect(
    antigravityAuthFailureReason({ failureKind: 'notSignedIn', text: 'Authentication required' })
  ).toBe('signedOut')
})

it('words an unconfirmed sign-in failure as "can’t check" with a manual Sign in action', () => {
  const view = nativeChatSignInNoticeView({
    kind: 'notSignedIn',
    agent: 'antigravity',
    setup: null,
    signInUnconfirmed: true
  })
  expect(view).toMatchObject({
    signedIn: false,
    button: { label: 'Sign in' },
    steps: 'Not sent: can’t check Antigravity sign-in right now. Send again.'
  })
})

it('keeps Sign in on definite absence', () => {
  const view = nativeChatSignInNoticeView({ kind: 'notSignedIn', agent: 'antigravity', setup: null })
  expect(view?.button).not.toBeNull()
})

it('does not treat a legacy false as a checked Google login', () => {
  const legacy: AntigravityChatAuthDetection = {
    method: unchecked.method,
    googleSignIn: unchecked.googleSignIn,
    apiKey: unchecked.apiKey,
    adc: unchecked.adc,
    liveChats: unchecked.liveChats,
    agySignedOut: false
  }
  const google = antigravityChatAuthMenuItems(legacy, true).find(
    (item) => item.method === 'oauth-personal'
  )
  expect(google).toMatchObject({ detected: false, unchecked: true })
})
