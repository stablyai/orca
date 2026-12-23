# Agent secret guard

Two parts keep secrets out of what agents show and what Quibo keeps. Both are guards against
accidents, not a sandbox: an agent that sets out to read a secret as the same user still can.
[The credential broker](CREDENTIAL-BROKER.md) goes further: agents are not given credentials at all.

## The hook

`src/packages/quibo-engine/hooks/secret-guard.mjs` is a Claude Code `PreToolUse` hook. It refuses,
before the tool runs:

- Shell commands that print the environment: `env`, `printenv`, bare `set` or `export`,
  `declare -p`, `ps eww`, `/proc/*/environ`, and inline Node, Python, Ruby or Perl that prints it.
- Printing a variable whose name has TOKEN, KEY, SECRET or PASSWORD in it.
- Showing a file that holds secrets, with a shell command, `Read` or `Grep`: `.env*`; shell profiles
  (zsh, bash, `.profile`, `config.fish`); `.netrc`, `.git-credentials`, `.pgpass`, gh `hosts.yml`,
  `.aws/credentials`, `.docker/config.json`, the `.npmrc` of a home folder, and `id_*` private keys.
  Templates such as `.env.example` and `id_*.pub` are fine.
- Commands that print a stored credential: `gh auth token`, `gh auth status -t`,
  `security find-generic-password -w`, `git credential fill`, and the same in npm, aws and gcloud.
  This includes `GH_TOKEN=$(gh auth token) cmd`; `gh` finds its own login without it.

It reads pipes, `;`, `&&`, `$( )`, here-documents, `bash -lc '…'`, `sudo`, `env -i … bash -c`, and
PowerShell. `env -i cmd`, `env FOO=1 cmd`, `set -e` and `curl -H "… $API_TOKEN"` still run. The
refusal says what to do instead. If the hook crashes, is missing, or cannot read its input, the tool
does not run. If Claude Code itself gives up on it (a timeout), the tool does run.

### Sessions Quibo starts

The engine adds the hook to `.claude/settings.local.json` of the workspace at every launch, next to
the hooks already there, and keeps that file out of git. In a project folder that is not a
repository it removes its entry again when the last session is cleaned up. When it cannot add it
(the repository tracks that file, or it is not valid JSON), the run goes on without the hook and the
engine log says so.

### Any other session

For a session Quibo does not start, such as a lead or standing agent, add this to the `hooks` of a
Claude Code settings file, with both absolute paths filled in. Keep the entries already there.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|PowerShell|Read|Grep|Monitor",
        "hooks": [
          {
            "type": "command",
            "shell": "bash",
            "command": "'/absolute/path/to/node' '/absolute/path/to/quibo/src/packages/quibo-engine/hooks/secret-guard.mjs' || exit 2"
          }
        ]
      }
    ]
  }
}
```

The file has no dependencies, so a copy of it works too. New sessions pick it up. If either path
stops existing, every matched tool is refused until the entry is fixed or removed.

## Redaction

`src/redaction.ts`, the same file in `@quibo/engine` and `@quibo/core`, removes what looks like a
secret: GitHub, OpenAI, Anthropic, Slack, AWS, Stripe, npm and Google tokens, JWTs, private key
blocks, passwords in URLs, values labelled as a secret, and long random base64. Git SHAs, UUIDs,
paths, links and package integrity hashes stay.

It runs where data is written: tickets, comments, events, evaluations, session files, unsent
results, changes received from other engines, and the diagrams saved with a ticket. Text captured
from an agent or its terminal is cleaned as it is read.

## What still gets through

- A script the agent writes and then runs, `cp .env x; cat x`, `echo env | bash`, a recursive
  `grep` that reaches a `.env`, and secrets in files not listed above.
- `.pem` and `.p12` files, and private keys not named `id_*`: a name does not tell a private key from
  a public certificate. Redaction still removes a private key block from what Quibo stores.
- Files known by their folder, opened after a `cd`: `cd ~/.aws && cat credentials`.
- PowerShell profiles, and credential commands of tools not listed above.
- An agent that edits its own settings, and agents other than Claude Code: they get no hook.
- Windows without Git Bash: the hook needs it.
- Redaction cannot know a secret with no known shape and no label, or one split over lines.
- Claude Code's own session files are not rewritten. Nor is what was stored before this existed,
  or what a computer pulls from a central engine that still runs an older version.
