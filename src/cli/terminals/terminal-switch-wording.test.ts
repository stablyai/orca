// terminal switch only asks a window; help, the agent guide and its own output must not say more.
import { expect, it } from 'vitest'
import { findCommandSpec } from '../arguments/args'
import { ROOT_HELP_TEXT_PRIMARY } from '../discovery/root-help-text-primary'
import { BUNDLED_SKILL_GUIDES } from '../skills/bundled-skill-guides'
import { COMMAND_SPECS } from '../specs'
import { formatTerminalFocus } from './terminal-format'

it('describes terminal switch in help as a request, host first, with a conditional local fallback', () => {
  const spec = findCommandSpec(COMMAND_SPECS, ['terminal', 'switch'])
  const notes = spec?.notes?.join(' ') ?? ''
  expect(spec?.summary).toBe('Ask an Orca window to show a terminal tab')
  expect(notes).toContain('not to take someone to a terminal from a chat')
  expect(notes).toContain(
    "With --environment, Orca first asks that server's own window; only when the server reports it did not show the terminal (a headless `orca serve` has no window) does it ask the desktop app on this machine to reveal it."
  )
  const rootLine = ROOT_HELP_TEXT_PRIMARY.split('\n').find((line) =>
    line.trim().startsWith('terminal switch ')
  )
  expect(rootLine).toBe('  terminal switch           Ask an Orca window to show a terminal tab')
})

it('tells agents in the bundled CLI guide not to use terminal switch to take someone somewhere', () => {
  const guide = BUNDLED_SKILL_GUIDES.find((entry) => entry.name === 'orca-cli')?.markdown ?? ''
  expect(guide).toContain(
    'Run it only when the user asked to switch, never to take someone to a terminal from a chat, and never claim their screen changed.'
  )
  expect(guide).toContain(
    "`terminal switch --environment <name>` first asks that server's own window."
  )
  expect(guide).not.toContain('changes the terminal the user is looking at')
  expect(guide).not.toContain('moves the desktop app on this machine')
})

it('reports a focus as requested, never as done, and a refused one without guessing why', () => {
  const focus = { handle: 'term_scan', tabId: 'tab', worktreeId: 'repo::/scan', navigated: true }
  expect(formatTerminalFocus({ focus })).toBe('Requested focus for terminal term_scan (tab tab).')
  expect(formatTerminalFocus({ focus: { ...focus, navigated: false } })).toBe(
    'Focus request for terminal term_scan (tab tab) did not go through: no Orca window was open, the request could not be submitted, or a newer request replaced it.'
  )
})
