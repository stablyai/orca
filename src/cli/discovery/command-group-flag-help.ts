// The first group whose table has the flag wins, so a subgroup comes before its parent; a group's
// own command (`review findings`) matches it too.
const COMMAND_GROUP_FLAG_HELP: readonly { group: string; flags: Record<string, string> }[] = [
  {
    group: 'linear view',
    flags: {
      id: '--id <id|url>         Linear custom view UUID, slug, or URL',
      limit: '--limit <n>            Max rows to return (default and cap 50)'
    }
  },
  {
    group: 'linear',
    flags: {
      workspace: '--workspace <id>      Connected Linear workspace id',
      body: '--body <text>         Linear comment or issue body',
      'body-file': '--body-file <path|->  Read Linear body from a file or stdin',
      'write-id': '--write-id <uuid>     Retry id from linear_write_unconfirmed',
      to: '--to <state>          Exact Linear workflow state name'
    }
  },
  {
    group: 'orchestration',
    flags: {
      full: '--full                 Print the full record Orca returned instead of the concise view',
      from: '--from <handle>        Caller handle (optional; defaults to the current chat session or ORCA_TERMINAL_HANDLE)'
    }
  },
  {
    group: 'review findings',
    flags: {
      reviewer:
        '--reviewer <id>        Only this reviewer: claude, codex, coderabbit or custom:<id>',
      run: '--run <run-id>         Only this run (default: every run)'
    }
  },
  {
    group: 'review',
    flags: {
      reviewer:
        '--reviewer <ids>       Comma-separated reviewers: claude, codex, coderabbit or custom:<id>',
      range: '--range <range>        What to review: uncommitted (default), branch or snapshot',
      base: '--base <ref>           Ref to compare against (required by --range branch)',
      snapshot: '--snapshot <oid>       Commit or tree to review with --range snapshot',
      origin: '--origin <label>       Who asked, e.g. bot:review; kept on the run and its findings',
      supersede: '--supersede            Cancel a review already running in the workspace',
      'skip-if-same-diff':
        '--skip-if-same-diff    Return the latest run when it reviewed the same diff and reviewers',
      'no-wait': '--no-wait              Return the run id at once instead of waiting',
      run: '--run <run-id>         Review run to read or cancel (default: the latest)',
      'include-sent': '--include-sent         Include findings already sent to an agent'
    }
  },
  {
    group: 'account',
    flags: {
      agent:
        '--agent <id>           Account provider: claude, codex, opencode, devin, muse, or antigravity'
    }
  }
]

export function formatCommandGroupFlagHelp(command: string, flag: string): string | undefined {
  return COMMAND_GROUP_FLAG_HELP.find(
    ({ group, flags }) =>
      (command === group || command.startsWith(`${group} `)) && flags[flag] !== undefined
  )?.flags[flag]
}
