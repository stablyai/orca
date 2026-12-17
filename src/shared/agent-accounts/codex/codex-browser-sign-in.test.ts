import { expect, it } from 'vitest'
import { codexBrowserSignInState } from './codex-browser-sign-in'

it('only arms a Codex login for one state and the fixed local callback', () => {
  const page =
    'https://auth.openai.com/oauth/authorize?response_type=code&code_challenge=challenge&code_challenge_method=S256&state=a%2Bb'
  const callback = 'http://127.0.0.1:1455/auth/callback'
  const url = `${page}&redirect_uri=${encodeURIComponent(callback)}`
  expect(codexBrowserSignInState(url)).toBe('a+b')
  expect(codexBrowserSignInState(url.replace('127.0.0.1', 'localhost'))).toBe('a+b')
  expect(
    codexBrowserSignInState(url.replace('auth.openai.com', 'auth.openai.com.example.org'))
  ).toBeNull()
  expect(codexBrowserSignInState(url.replace('127.0.0.1', 'example.org'))).toBeNull()
  expect(codexBrowserSignInState(url.replace('1455', '1456'))).toBeNull()
  expect(codexBrowserSignInState(`${url}&redirect_uri=${callback}`)).toBeNull()
  expect(codexBrowserSignInState(`${url}&state=other`)).toBeNull()
  expect(codexBrowserSignInState(url.replace('state=', 'missing='))).toBeNull()
})
