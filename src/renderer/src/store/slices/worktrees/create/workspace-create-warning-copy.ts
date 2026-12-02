import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { localizeWslDistroHoldText } from '@/runtime/hosts/wsl/wsl-distro-hold-copy'
import { localizeTerminalSpawnHints } from '@/components/terminal-pane/errors/terminal-spawn-error-display'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { joinSentences } from '../../../../../../shared/text/sentence-joining'
import type {
  CreateWarningItem,
  CreateWarningTerminalCause
} from '../../../../../../shared/worktree/creation/create-warning-details'
import { readCreateWarningItems } from '../../../../../../shared/worktree/creation/create-warning-details-schema'

export type CreateWarningExtra = { title?: string; text: string }

export type CreateWarningPresentation =
  | {
      kind: 'typed'
      title: string
      cause: string
      extras: CreateWarningExtra[]
      /** "Show details" when the only hidden line is host detail; "Show N more" otherwise. */
      toggle: 'more' | 'details' | null
    }
  | { kind: 'text'; text: string }

type TerminalItem = Extract<CreateWarningItem, { kind: 'terminal_start_failed' }>

function localizeNote(text: string, t: Translate): string {
  return localizeTerminalSpawnHints(localizeWslDistroHoldText(text, t), t)
}

function terminalTitle(item: TerminalItem, t: Translate): string {
  // Why `nest: false`: the agent and distro names are data, never catalog references.
  const agent = item.agent ? { agent: formatAgentTypeLabel(item.agent), nest: false } : undefined
  if (item.unconfirmed) {
    if (item.terminal === 'setup') {
      return t(
        'workspaceCreateWarning.title.setupUnconfirmed',
        "Couldn't confirm the setup script started"
      )
    }
    return agent
      ? t(
          'workspaceCreateWarning.title.agentUnconfirmed',
          "Couldn't confirm {{agent}} started",
          agent
        )
      : t(
          'workspaceCreateWarning.title.terminalUnconfirmed',
          "Couldn't confirm the terminal opened"
        )
  }
  // Only a known refusal proves the terminal never ran, so only it may say the agent didn't start.
  if (item.cause.kind === 'unknown') {
    if (item.terminal === 'setup') {
      return t('workspaceCreateWarning.title.setupProblem', 'Problem starting the setup script')
    }
    return agent
      ? t(
          'workspaceCreateWarning.title.agentProblem',
          'Problem opening the terminal for {{agent}}',
          agent
        )
      : t('workspaceCreateWarning.title.terminalProblem', 'Problem opening the terminal')
  }
  if (item.terminal === 'setup') {
    return t('workspaceCreateWarning.title.setupNotRun', "Setup script didn't run")
  }
  return agent
    ? t('workspaceCreateWarning.title.agentNotStarted', "{{agent}} didn't start", agent)
    : t('workspaceCreateWarning.title.terminalNotOpened', "Terminal didn't open")
}

/** The short fix for a known refusal; '' for `unknown`, whose explanation is the host detail. */
function terminalCause(cause: CreateWarningTerminalCause, t: Translate): string {
  switch (cause.kind) {
    case 'wsl_distro_hold':
      return cause.state === 'stopped'
        ? t(
            'workspaceCreateWarning.cause.wslStopped',
            'WSL distro {{distro}} is stopped. Start it, then try again.',
            { distro: cause.distro, nest: false }
          )
        : t(
            'workspaceCreateWarning.cause.wslUnverifiable',
            "Orca couldn't check whether WSL distro {{distro}} is running. Start it, then try again.",
            { distro: cause.distro, nest: false }
          )
    case 'terminal_host_cap':
      // The counts are for agents; this copy never shows them.
      return t(
        'workspaceCreateWarning.cause.hostTerminalCap',
        'This host has reached its terminal limit. Close a terminal, then try again.'
      )
    case 'pty_allocation_limit':
      return t(
        'workspaceCreateWarning.cause.ptyAllocationLimit',
        'This host ran out of terminal devices. Close unused terminals, then try again.'
      )
    case 'terminal_process_limit':
      return t(
        'workspaceCreateWarning.cause.terminalProcessLimit',
        "This host can't start another terminal process. Close unused terminals or apps, then try again."
      )
    case 'git_bash_console_capacity':
      return t(
        'workspaceCreateWarning.cause.gitBashConsoleCapacity',
        'Git Bash reached its limit of 128 open terminals. Close some, then try again.'
      )
    case 'unknown':
      return ''
  }
}

/** The legacy text for hosts or results without bound typed parts, localized where its hints are known. */
function legacyText(warning: string, t: Translate): CreateWarningPresentation {
  return { kind: 'text', text: localizeNote(warning, t) }
}

/** A create warning as a short title and fix, with the rest one step away; null when there is none. */
export function presentCreateWarning(
  result: { warning?: string; warningDetails?: unknown },
  t: Translate = translate
): CreateWarningPresentation | null {
  if (!result.warning) {
    return null
  }
  const items = readCreateWarningItems(result)
  if (!items) {
    return legacyText(result.warning, t)
  }
  const terminals = items.filter(
    (item): item is TerminalItem => item.kind === 'terminal_start_failed'
  )
  const notes = items.flatMap((item) => (item.kind === 'note' ? [localizeNote(item.text, t)] : []))
  const [first, ...otherTerminals] = terminals
  if (!first) {
    return { kind: 'text', text: joinSentences(notes) }
  }
  const cause = terminalCause(first.cause, t)
  const extras: CreateWarningExtra[] = [
    ...(cause === '' && first.detail !== '' ? [{ text: first.detail }] : []),
    ...otherTerminals.map((item) => ({
      title: terminalTitle(item, t),
      text: terminalCause(item.cause, t) || item.detail
    })),
    ...notes.map((text) => ({ text }))
  ]
  return {
    kind: 'typed',
    title: terminalTitle(first, t),
    cause,
    extras,
    // "Show details" only when the one hidden line is the first failure's own host detail.
    toggle:
      extras.length === 0
        ? null
        : cause === '' && first.detail !== '' && extras.length === 1
          ? 'details'
          : 'more'
  }
}
