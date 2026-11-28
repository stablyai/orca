import { expect, it } from 'vitest'
import type { AntigravityChatAuthDetection } from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import type { AntigravityChatSignInView } from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import { antigravityChatSignInPrompt } from '@/components/provider-accounts/antigravity-chat-runtime-sign-in-policy'
import { nativeChatSignInNoticeView } from '../host-access/native-chat-sign-in-notice'
import { nativeChatAgySignedOutBeforeSend } from '../host-access/native-chat-sign-in-account'
import {
  antigravityAuthFailureReason,
  antigravityChatAuthAlternatives,
  antigravityChatAuthMenuItems
} from './antigravity-chat-auth-choices'

type Versioned = AntigravityChatAuthDetection & {
  agySignIn: { version: 1; state: 'unknown' | 'signedOut' }
}

const unchecked: Versioned = {
  method: 'gemini-api-key',
  googleSignIn: { personal: false, business: false },
  agySignIn: { version: 1, state: 'unknown' },
  apiKey: { available: true, source: 'saved' },
  adc: { available: false, project: null },
  liveChats: 0
}

const googleRow = (detection: AntigravityChatAuthDetection) =>
  antigravityChatAuthMenuItems(detection, true).find((item) => item.method === 'oauth-personal')

it('marks the Google row "can’t check" in the sign-in method menu, never detected', () => {
  expect(googleRow(unchecked)).toMatchObject({ detected: false, unchecked: true })
})

// signedOut stays in the type for later hosts; this build never shows it as a sign-out.
it('reads a reserved signed-out state as "can’t check"', () => {
  expect(googleRow({ ...unchecked, agySignIn: { version: 1, state: 'signedOut' } })).toMatchObject({
    detected: false,
    unchecked: true
  })
})

it('never asks "Use your Google sign-in instead?" for a login it could not check', () => {
  expect(antigravityChatAuthAlternatives(unchecked)).not.toContainEqual({
    method: 'oauth-personal'
  })
})

// An auth-required answer from agy is what a stalled keyring produces too, so no Antigravity
// failure leads with "Antigravity isn't signed in.", flagged or not.
it('never leads with "Antigravity isn\'t signed in." for a sign-in failure', () => {
  expect(
    antigravityAuthFailureReason({ failureKind: 'notSignedIn', text: 'Authentication required' })
  ).toBeNull()
})

it('words a sign-in failure as "can’t check" with a manual Sign in action', () => {
  const view = nativeChatSignInNoticeView({
    kind: 'notSignedIn',
    agent: 'antigravity',
    setup: null
  })
  expect(view).toMatchObject({
    signedIn: false,
    button: { label: 'Sign in' },
    steps: 'Not sent: can’t check Antigravity sign-in right now. Send again.'
  })
})

// A row from before this build, or from an older host, carries the same notSignedIn fact.
it('reads a historical sign-in row the same way, with Sign in', () => {
  const view = nativeChatSignInNoticeView({
    kind: 'notSignedIn',
    agent: 'Antigravity',
    account: 'system',
    setup: null
  })
  expect(view?.steps).toBe('Not sent: can’t check Antigravity sign-in right now. Send again.')
  expect(view?.button).not.toBeNull()
})

it.each([false, true])('does not treat an older host’s agySignedOut: %s as checked', (flag) => {
  const legacy: AntigravityChatAuthDetection = {
    method: unchecked.method,
    googleSignIn: unchecked.googleSignIn,
    apiKey: unchecked.apiKey,
    adc: unchecked.adc,
    liveChats: unchecked.liveChats,
    agySignedOut: flag
  }
  expect(googleRow(legacy)).toMatchObject({ detected: false, unchecked: true })
})

// "It never blocks a send on a guess": the actual refusal comes at launch or prompt.
it('never refuses a send before it is sent, even on an older host’s signed-out flag', () => {
  expect(nativeChatAgySignedOutBeforeSend(true, [])).toBeNull()
})

const view = (over: Partial<AntigravityChatSignInView>): AntigravityChatSignInView => ({
  status: 'known',
  flow: null,
  auth: 'unknown',
  error: null,
  openFailed: false,
  retryIntent: 'signIn',
  ...over
})

// An older host can still publish auth: 'signedOut'; nobody clicked Sign in, so no strip.
it('shows no sign-in strip for a signed-out snapshot nobody started a sign-in for', () => {
  expect(antigravityChatSignInPrompt(view({ auth: 'signedOut' }))).toBeNull()
})

it('keeps the strip for a sign-in the person started', () => {
  expect(
    antigravityChatSignInPrompt(
      view({ flow: { flowId: 'f1', phase: 'waiting', intent: 'signIn' } })
    )
  ).toBe('signingIn')
  expect(
    antigravityChatSignInPrompt(
      view({ auth: 'signedOut', flow: { flowId: 'f1', phase: 'failed', error: 'Code refused' } })
    )
  ).toBe('failed')
})
