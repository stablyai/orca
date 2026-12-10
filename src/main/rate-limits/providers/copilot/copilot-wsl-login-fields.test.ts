import { describe, expect, it } from 'vitest'
import { parseCopilotLoginFields } from './copilot-wsl-login-fields'

describe('parseCopilotLoginFields', () => {
  it('prefers the last signed-in user over saved ones, keeping its host', () => {
    expect(
      parseCopilotLoginFields([
        '"loggedInUsers": [',
        '"host": "https://ghe.example.com"',
        '"login": "first"',
        '"login": "second"',
        '"lastLoggedInUser": {',
        '"host": "https://github.com"',
        '"login": "last"'
      ])
    ).toEqual({ login: 'last', host: 'github.com' })
  })

  it("never attaches another section's host to a saved user", () => {
    expect(
      parseCopilotLoginFields([
        '"logged_in_users": [',
        '"login": "dev"',
        '"proxy": {',
        '"host": "evil"'
      ])
    ).toEqual({ login: 'dev', host: 'github.com' })
  })

  it('ignores login fields outside the sign-in sections', () => {
    expect(parseCopilotLoginFields(['"other": {', '"login": "nope"'])).toBeNull()
  })
})
