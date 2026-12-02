import { describe, expect, it, vi } from 'vitest'
import { TerminalHostCapError } from '../../../shared/terminal/pty/lifecycle/terminal-host-cap-refusal'
import {
  NO_CREATE_WARNING,
  appendCreateWarningNote,
  createWarningFields
} from '../../../shared/worktree/creation/create-warning-details'
import { readCreateWarningItems } from '../../../shared/worktree/creation/create-warning-details-schema'
import {
  appendWorktreeCreateWarning,
  appendWorktreeTerminalFailure
} from './worktree-create-terminal-warning'

vi.spyOn(console, 'warn').mockImplementation(() => {})

const capped = new TerminalHostCapError(4, 4)

describe('appendWorktreeTerminalFailure', () => {
  it('keeps the local create legacy sentences byte for byte, typed beside them', () => {
    const startup = appendWorktreeTerminalFailure(
      NO_CREATE_WARNING,
      'startup',
      '/repo/wt',
      capped,
      'claude'
    )
    expect(startup.warning).toBe(
      `Failed to create the startup terminal for /repo/wt: ${capped.message}`
    )

    // The setup sentence has always started lowercase, even alone.
    const setup = appendWorktreeTerminalFailure(NO_CREATE_WARNING, 'setup', '/repo/wt', capped)
    expect(setup.warning).toBe(
      `failed to create the setup terminal for /repo/wt: ${capped.message}`
    )

    const afterNote = appendWorktreeTerminalFailure(
      appendCreateWarningNote(
        NO_CREATE_WARNING,
        'Copied 2 of 3 include paths.',
        appendWorktreeCreateWarning
      ),
      'startup',
      '/repo/wt',
      new Error('spawn EACCES')
    )
    const fields = createWarningFields(afterNote)
    expect(fields.warning).toBe(
      'Copied 2 of 3 include paths. Also failed to create the startup terminal for /repo/wt: spawn EACCES'
    )
    expect(readCreateWarningItems(fields)).toEqual([
      { kind: 'note', text: 'Copied 2 of 3 include paths.' },
      {
        kind: 'terminal_start_failed',
        terminal: 'startup',
        cause: { kind: 'unknown' },
        detail: 'spawn EACCES'
      }
    ])
    expect(readCreateWarningItems(createWarningFields(startup))).toEqual([
      {
        kind: 'terminal_start_failed',
        terminal: 'startup',
        cause: { kind: 'terminal_host_cap', inUse: 4, limit: 4 },
        detail: '',
        agent: 'claude'
      }
    ])
  })
})
