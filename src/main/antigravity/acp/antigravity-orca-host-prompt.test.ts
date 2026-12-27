import { expect, it } from 'vitest'
import { ANTIGRAVITY_ORCA_HOST_PROMPT } from './antigravity-orca-host-prompt'

it('tells the agent not to emit plugin-card tags and to use the sign-in fallback', () => {
  expect(ANTIGRAVITY_ORCA_HOST_PROMPT).toContain(
    'does not render Antigravity `<plugin-card>` tags'
  )
  expect(ANTIGRAVITY_ORCA_HOST_PROMPT).toContain(
    'Never emit a `<plugin-card>` tag, even when a tool or plugin CLI asks for one'
  )
  expect(ANTIGRAVITY_ORCA_HOST_PROMPT).toContain('fallback sign-in URL')
  expect(ANTIGRAVITY_ORCA_HOST_PROMPT).toContain('`<automation-card>` tags')
})

it('keeps the existing host prompt boundaries', () => {
  expect(ANTIGRAVITY_ORCA_HOST_PROMPT).toContain('`sidecar://` links')
  expect(ANTIGRAVITY_ORCA_HOST_PROMPT).toContain("Antigravity's Proceed button")
  expect(ANTIGRAVITY_ORCA_HOST_PROMPT).toContain('ask_question')
})
