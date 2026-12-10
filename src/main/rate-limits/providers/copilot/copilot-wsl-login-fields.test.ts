import { describe, expect, it } from 'vitest'
import { parseCopilotLoginFields } from './copilot-wsl-login-fields'

const lines = (...tokens: string[]): string[] => tokens

describe('parseCopilotLoginFields', () => {
  it('prefers the last signed-in user over saved ones, keeping its host', () => {
    expect(
      parseCopilotLoginFields(
        lines(
          '{',
          '"loggedInUsers": [',
          '{',
          '"host": "https://ghe.example.com"',
          '"login": "first"',
          '}',
          ']',
          '"lastLoggedInUser": {',
          '"host": "https://github.com"',
          '"login": "last"',
          '}',
          '}'
        )
      )
    ).toEqual({ login: 'last', host: 'github.com' })
  })

  it("never pairs a host-less saved user with the next user's host", () => {
    expect(
      parseCopilotLoginFields(
        lines(
          '{',
          '"logged_in_users": [',
          '{',
          '"login": "dev"',
          '}',
          '{',
          '"host": "https://ghe.example.com"',
          '"login": "other"',
          '}',
          ']',
          '}'
        )
      )
    ).toEqual({ login: 'dev', host: 'github.com' })
  })

  it("never attaches a nested object's host to a user", () => {
    expect(
      parseCopilotLoginFields(
        lines(
          '{',
          '"lastLoggedInUser": {',
          '"login": "dev"',
          '"proxy": {',
          '"host": "evil.example.com"',
          '}',
          '}',
          '}'
        )
      )
    ).toEqual({ login: 'dev', host: 'github.com' })
  })

  it('ignores login fields outside the sign-in sections', () => {
    expect(
      parseCopilotLoginFields(lines('{', '"other": {', '"login": "nope"', '}', '}'))
    ).toBeNull()
  })
})
