// The first group whose table has the flag wins, so a subgroup comes before its parent.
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
    group: 'orchestration checkpoint',
    flags: {
      run: '--run <id>              Run whose handoff to read or replace',
      'claude-session':
        '--claude-session <uuid>  Read a matching Claude Code SessionStart event from stdin',
      'if-revision': '--if-revision <n>      Revision returned by checkpoint show',
      note: '--note <text>           Complete handoff, up to 4096 UTF-16 code units',
      task: '--task <id>             Task in this Run to check when showing the handoff'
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
    group: 'account',
    flags: {
      agent:
        '--agent <id>           Account provider: claude, codex, opencode, devin, muse, or antigravity'
    }
  }
]

export function formatCommandGroupFlagHelp(command: string, flag: string): string | undefined {
  return COMMAND_GROUP_FLAG_HELP.find(
    ({ group, flags }) => command.startsWith(`${group} `) && flags[flag] !== undefined
  )?.flags[flag]
}
