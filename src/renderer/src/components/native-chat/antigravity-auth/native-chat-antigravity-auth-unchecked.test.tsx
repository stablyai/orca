// @vitest-environment happy-dom

import { useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { AntigravityChatAuthDetection } from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callAntigravityChatAuthConfig } from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { startAntigravityChatSignIn } from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import {
  NativeChatAntigravityAuthProvider,
  useNativeChatAntigravityAuth
} from './native-chat-antigravity-auth'

type Detection = AntigravityChatAuthDetection & {
  agySignIn?: { version: 1; state: 'unknown' | 'signedOut' }
}

let detection: Detection | null
let afterSwitch: Detection['agySignIn']

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client', () => ({
  callAntigravityChatAuthConfig: vi.fn(async (_host, config?: { method: string }) => {
    if (config?.method === 'oauth-personal' && detection && afterSwitch) {
      detection = { ...detection, method: 'oauth-personal', agySignIn: afterSwitch }
    }
    return { method: 'gemini-api-key' }
  })
}))
vi.mock('@/runtime/provider-accounts/sign-in/antigravity-chat-auth-detection', () => ({
  readAntigravityChatAuthDetection: () => detection,
  refreshAntigravityChatAuthDetection: async () => true,
  refreshAntigravityChatAuthDetectionAt: () => {},
  useAntigravityChatAuthDetection: () => detection
}))
vi.mock('@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status', () => ({
  readAntigravityChatSignInSnapshot: () => null,
  startAntigravityChatSignIn: vi.fn(async () => {}),
  subscribeAntigravityChatSignIns: () => () => {}
}))
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: () => 'supported'
}))
vi.mock('@/components/provider-accounts/use-antigravity-chat-sign-in', () => ({
  useAntigravityChatSignIn: () => {}
}))
vi.mock('@/components/provider-accounts/open-antigravity-sign-in-settings', () => ({
  openAntigravitySignInSettings: () => {}
}))
vi.mock('../pane/ownership/native-chat-view-memory', () => ({
  useNativeChatViewGuard: <T,>(_key: string, initial: T) => {
    const [value, setValue] = useState(initial)
    const latest = useRef(value)
    latest.current = value
    const set = (next: T) => {
      latest.current = next
      setValue(next)
    }
    return [value, set, () => latest.current] as const
  }
}))

function SwitchToGoogle(): React.JSX.Element {
  const auth = useNativeChatAntigravityAuth()
  return (
    <>
      <button type="button" onClick={() => auth?.switchTo('oauth-personal')}>
        Use Google account
      </button>
      <button type="button" onClick={() => auth?.signInWithGoogle()}>
        Sign in
      </button>
    </>
  )
}

function renderChat(host: RuntimeClientTarget = { kind: 'local' }): void {
  render(
    <NativeChatAntigravityAuthProvider target={{ host, ownLogin: false }}>
      <SwitchToGoogle />
    </NativeChatAntigravityAuthProvider>
  )
}

function renderSwitch(): void {
  renderChat()
  fireEvent.click(screen.getByRole('button', { name: 'Use Google account' }))
}

const base: AntigravityChatAuthDetection = {
  method: 'gemini-api-key',
  googleSignIn: { personal: false, business: false },
  apiKey: { available: true, source: 'saved' },
  adc: { available: false, project: null },
  liveChats: 0
}

beforeEach(() => {
  afterSwitch = undefined
  vi.mocked(startAntigravityChatSignIn).mockClear()
  vi.mocked(callAntigravityChatAuthConfig).mockClear()
  vi.mocked(toast.success).mockClear()
})

afterEach(cleanup)

// Incident replay, worst visible effect: one keychain read that didn't answer made Orca itself
// open a Google sign-in for a login that was there the whole time. The owner's decision ("Ship
// the smaller fix") goes further: switching never starts a sign-in, even when the host has no
// Google login at all. The switch is saved and Sign in waits for a click.
it.each([
  ['versioned unknown', { ...base, agySignIn: { version: 1, state: 'unknown' } }, undefined],
  ['legacy false', { ...base, agySignedOut: false }, undefined],
  ['a definitely absent Google login', base, undefined],
  ['a reserved signed-out state after the switch', base, { version: 1, state: 'signedOut' }]
] satisfies [string, Detection, Detection['agySignIn']][])(
  'switches without auto-sign-in on %s',
  async (_classification, value, after) => {
    detection = value
    afterSwitch = after
    renderSwitch()
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    expect(callAntigravityChatAuthConfig).toHaveBeenCalledWith(
      { kind: 'local' },
      expect.objectContaining({ method: 'oauth-personal' })
    )
    expect(startAntigravityChatSignIn).not.toHaveBeenCalled()
  }
)

// The host's first detection hasn't arrived (or an older host sends none): nothing is known.
it('never starts a sign-in while there is no detection at all', async () => {
  detection = null
  renderSwitch()
  // Without a detection Orca can't rule out running chats, so it asks before switching.
  fireEvent.click(await screen.findByRole('button', { name: 'Switch' }))
  await waitFor(() => expect(toast.success).toHaveBeenCalled())
  expect(startAntigravityChatSignIn).not.toHaveBeenCalled()
})

// Manual recovery goes to the chat's own host and its configured Google method.
it("signs in only on click, on the chat's own host", async () => {
  detection = { ...base, method: 'oauth-personal' }
  const host: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }
  renderChat(host)
  expect(startAntigravityChatSignIn).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  await waitFor(() => expect(startAntigravityChatSignIn).toHaveBeenCalledTimes(1))
  expect(startAntigravityChatSignIn).toHaveBeenCalledWith(host, 'signIn')
  expect(callAntigravityChatAuthConfig).not.toHaveBeenCalled()
})
