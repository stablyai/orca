import { describe, expect, it } from 'vitest'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { wslDistroHoldMessage } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { TerminalHostCapError } from '../../../../../../shared/terminal/pty/lifecycle/terminal-host-cap-refusal'
import {
  NO_CREATE_WARNING,
  appendCreateWarning,
  appendCreateWarningNote,
  createWarningFields,
  createWarningNote,
  type CreateWarningItem,
  type CreateWarningTerminalCause
} from '../../../../../../shared/worktree/creation/create-warning-details'
import type { Translate } from '@/i18n/use-translate'
import { presentCreateWarning } from './workspace-create-warning-copy'

const also = (current: string | undefined, next: string): string =>
  current ? `${current} Also ${next}` : next

type Terminal = Extract<CreateWarningItem, { kind: 'terminal_start_failed' }>

function failed(overrides: Partial<Terminal> = {}): Terminal {
  return {
    kind: 'terminal_start_failed',
    terminal: 'startup',
    cause: { kind: 'unknown' },
    detail: '',
    ...overrides
  }
}

/** A real bound pair: one legacy sentence per item, joined as hosts join them. */
function present(items: readonly CreateWarningItem[]) {
  const pair = items.reduce(
    (acc, item, index) =>
      item.kind === 'note'
        ? appendCreateWarningNote(acc, item.text, also)
        : appendCreateWarning(acc, `failed to start terminal ${index}.`, item, also),
    NO_CREATE_WARNING
  )
  return presentCreateWarning(createWarningFields(pair))
}

const claude = formatAgentTypeLabel('claude')

describe('presentCreateWarning', () => {
  it('names each terminal, and says it did not start only for a known refusal', () => {
    const title = (item: Terminal) => {
      const shown = present([item])
      return shown?.kind === 'typed' ? shown.title : null
    }
    const capped = { kind: 'terminal_host_cap' } as const
    expect(title(failed({ cause: capped, agent: 'claude' }))).toBe(`${claude} didn't start`)
    expect(title(failed({ cause: capped }))).toBe("Terminal didn't open")
    expect(title(failed({ cause: capped, terminal: 'setup' }))).toBe("Setup script didn't run")
    expect(title(failed({ agent: 'claude' }))).toBe(`Problem opening the terminal for ${claude}`)
    expect(title(failed())).toBe('Problem opening the terminal')
    expect(title(failed({ terminal: 'setup' }))).toBe('Problem starting the setup script')
    expect(title(failed({ cause: capped, agent: 'claude', unconfirmed: true }))).toBe(
      `Couldn't confirm ${claude} started`
    )
    expect(title(failed({ unconfirmed: true }))).toBe("Couldn't confirm the terminal opened")
    expect(title(failed({ terminal: 'setup', unconfirmed: true }))).toBe(
      "Couldn't confirm the setup script started"
    )
  })

  it('gives every known cause its short fix', () => {
    const causeOf = (cause: CreateWarningTerminalCause) => {
      const shown = present([failed({ cause })])
      return shown?.kind === 'typed' ? shown.cause : null
    }
    expect(causeOf({ kind: 'wsl_distro_hold', distro: 'Ubuntu', state: 'stopped' })).toBe(
      'WSL distro Ubuntu is stopped. Start it, then try again.'
    )
    expect(causeOf({ kind: 'wsl_distro_hold', distro: 'Ubuntu', state: 'unverifiable' })).toBe(
      "Orca couldn't check whether WSL distro Ubuntu is running. Start it, then try again."
    )
    expect(causeOf({ kind: 'terminal_host_cap', inUse: 9, limit: 9 })).toBe(
      'This host has reached its terminal limit. Close a terminal, then try again.'
    )
    expect(causeOf({ kind: 'pty_allocation_limit' })).toBe(
      'This host ran out of terminal devices. Close unused terminals, then try again.'
    )
    expect(causeOf({ kind: 'terminal_process_limit' })).toBe(
      "This host can't start another terminal process. Close unused terminals or apps, then try again."
    )
    expect(causeOf({ kind: 'git_bash_console_capacity' })).toBe(
      'Git Bash reached its limit of 128 open terminals. Close some, then try again.'
    )
    expect(causeOf({ kind: 'unknown' })).toBe('')
  })

  it('offers details only when the one hidden line is the failure’s own host detail', () => {
    const shown = (items: CreateWarningItem[]) => {
      const result = present(items)
      return result?.kind === 'typed' ? { toggle: result.toggle, extras: result.extras } : null
    }
    expect(shown([failed()])).toEqual({ toggle: null, extras: [] })
    expect(shown([failed({ detail: 'spawn EACCES' })])).toEqual({
      toggle: 'details',
      extras: [{ text: 'spawn EACCES' }]
    })
    expect(shown([failed({ detail: 'spawn EACCES' }), { kind: 'note', text: 'Copied.' }])).toEqual({
      toggle: 'more',
      extras: [{ text: 'spawn EACCES' }, { text: 'Copied.' }]
    })
    expect(shown([failed(), { kind: 'note', text: 'Copied.' }])?.toggle).toBe('more')
    expect(
      shown([failed({ cause: { kind: 'pty_allocation_limit' } }), failed({ terminal: 'setup' })])
    ).toEqual({
      toggle: 'more',
      extras: [{ title: 'Problem starting the setup script', text: '' }]
    })
  })

  it('shows notes alone as joined sentences, and untyped or over-budget text as it came', () => {
    expect(
      present([
        { kind: 'note', text: 'Copied 2 of 3 include paths.' },
        { kind: 'note', text: 'Upstream not set.' }
      ])
    ).toEqual({ kind: 'text', text: 'Copied 2 of 3 include paths. Upstream not set.' })

    expect(presentCreateWarning({ warning: 'Older host text.' })).toEqual({
      kind: 'text',
      text: 'Older host text.'
    })
    // Over the byte budget the host sends no details; the whole legacy text still shows.
    const long = 'x'.repeat(1000)
    const overBudget = createWarningFields(
      Array.from({ length: 9 }, () => long).reduce(
        (acc, note) => appendCreateWarningNote(acc, note, also),
        NO_CREATE_WARNING
      )
    )
    expect(overBudget.warningDetails).toBeUndefined()
    expect(presentCreateWarning(overBudget)).toEqual({ kind: 'text', text: overBudget.warning })
    expect(presentCreateWarning(createWarningFields(createWarningNote('One.')))).toEqual({
      kind: 'text',
      text: 'One.'
    })
    expect(presentCreateWarning({})).toBeNull()
  })

  it('localizes a real terminal hint in the legacy text when details went over budget', () => {
    const capped = new TerminalHostCapError(2, 2)
    const overBudget = createWarningFields(
      appendCreateWarning(
        Array.from({ length: 9 }, () => 'x'.repeat(1000)).reduce(
          (acc, note) => appendCreateWarningNote(acc, note, also),
          NO_CREATE_WARNING
        ),
        `failed to create the startup terminal for /repo/wt: ${capped.message}`,
        failed({ cause: { kind: 'terminal_host_cap', inUse: 2, limit: 2 } }),
        also
      )
    )
    expect(overBudget.warningDetails).toBeUndefined()
    const t: Translate = (key, fallback) =>
      key === 'auto.components.terminal.pane.TerminalErrorToast.hostTerminalCap'
        ? 'LOCALIZED HOST CAP'
        : fallback
    const shown = presentCreateWarning(overBudget, t)
    // The hint is swapped for the viewer's words, and its agent-only counts are dropped.
    expect(shown).toEqual({
      kind: 'text',
      text: overBudget.warning?.replace(capped.message, 'LOCALIZED HOST CAP')
    })
    expect(shown?.kind === 'text' && shown.text.endsWith('/repo/wt: LOCALIZED HOST CAP')).toBe(true)
  })

  it('renders names from hosts literally, never as catalog references or placeholders', () => {
    const tricky = '$t(workspaceCreateWarning.showLess){{agent}}'
    const typed = present([
      failed({ cause: { kind: 'wsl_distro_hold', distro: tricky, state: 'stopped' } })
    ])
    expect(typed?.kind === 'typed' && typed.cause).toBe(
      `WSL distro ${tricky} is stopped. Start it, then try again.`
    )
    // The legacy path localizes an older host's raw hold code the same way.
    const legacy = presentCreateWarning({ warning: wslDistroHoldMessage(tricky, 'stopped') })
    expect(legacy).toEqual({
      kind: 'text',
      text: `The WSL distro ${tricky} is stopped, so Orca didn't start this terminal. Start the distro, then try again.`
    })
  })
})
