import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { withBrowserPageTarget } from './browser-page-target'

/** `orca browser logins` / `login`: sign a desktop tab in from Orca's own password vault. */
export const BROWSER_PASSWORD_COMMAND_SPECS: CommandSpec[] = withBrowserPageTarget([
  {
    path: ['browser', 'logins'],
    summary: "List the saved logins Orca's vault has for a desktop browser tab's exact site",
    usage: 'orca browser logins --page <browserPageId> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree'],
    notes: ['Shows id, origin, username and last use only, never a password. Desktop tabs only.']
  },
  {
    path: ['browser', 'login'],
    summary: 'Sign a desktop browser tab in with a saved login the user lets you use',
    usage:
      'orca browser login --page <browserPageId> [--entry <id> | --username <name>] [--submit] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'entry', 'username', 'submit', 'worktree'],
    booleanFlags: ['submit'],
    notes: [
      'By default the user confirms each use with Touch ID or an Orca dialog, and always does for terminal and session agents; only a bot the login lists in Settings signs in without asking. The password goes from the vault into the page and never to you.',
      'Status is one of signed_in, filled, ambiguous, no_vault_item, no_login_form, needs_human, denied, failed, page_tainted, timeout. On failed, do not retry. A saved password under 8 characters is never filled (needs_human).',
      'After a fill, until the page loads a new document: eval, exec, wait --fn, wait --text, screenshot, full-screenshot, pdf, download and get value, get html or get text (any get but title, url, count and box) are refused, and get count, get box, is and wait <selector> take only a snapshot ref or a tag, id or class selector. If reads stay refused after the page moves on, reload it or open another page.',
      'Where a reply would show the filled password, even one the page made visible (a show-password button, a script copying it into text, the title, the URL or the console), it reads [redacted].'
    ]
  }
])
