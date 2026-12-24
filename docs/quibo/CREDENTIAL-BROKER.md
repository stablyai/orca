# Credential broker

Agents never hold tokens. They get the result of an operation that needs one. One switch per
organisation, off by default: **Settings > Secrets > Keep credentials away from agents**.

## Turning it on

1. Update the Quibo Engine first. An older one is recognised, and the switch says so.
2. Save `GITHUB_TOKEN` in the organisation's secrets, on the computer that runs its agents. A
   fine-grained token needs, for the organisation's repositories: Contents and Pull requests (read
   and write), Issues, Checks, Commit statuses and Actions (read).
3. Turn the switch on. Quibo reads every repository of the organisation once with that token. If one
   call fails, nothing changes and the reason is shown.

It is a setting of one computer: `quibo-credential-broker.json` in the app's data folder. The engine
on that computer reads it too. If the file cannot be read, GitHub calls and new agents stop; it never
counts as off. While it is off, everything is as before: secrets are given to terminals, nothing is
scrubbed, and agents use the computer's own logins. Agents that are already running keep what they
started with.

## Flow

1. An agent runs `gh`, which is Quibo's own small program, first on its `PATH`. It sends one
   operation to `POST /broker` of the engine.
2. The engine checks that the session is real and live, and takes its repository and branch from its
   own record. They are never parameters.
3. The engine sends the Quibo app one random id over the app's local socket. The app asks the engines
   of its switched-on organisations what the id stands for, with their own tokens. Exactly one may
   know it, and it works once. So a program that reaches the socket cannot make up a request.
4. The app opens the sealed `GITHUB_TOKEN`: the app's own Development value, else the organisation's.
   It runs one fixed operation in a child process and returns the redacted result.
5. Both write an audit line: who, operation, repository, outcome. Never arguments or values. The app's
   is `quibo-credential-broker.log` in its data folder; the engine's is in its log.

No RPC returns a value. If the app is closed, the secret is missing or the computer cannot seal, the
call fails and says what to do. It never falls back to another credential.

The engine's own GitHub calls (push, fetch, opening pull requests, the reconciler's reads) take the
same path. With the app closed, a finished run keeps its result in its session record, says on the
ticket that it waits, and tries again until the app is back, also after the engine restarts.

### Which session is calling

Each session gets a random token (`qbs_…`) at launch. The engine stores only its hash, and it stops
working when the session ends. The agent can see it, but it opens nothing beyond that session's own
scope. Redaction knows the prefix.

## Operations

| Allowed                                 | Refused                                                                           |
| --------------------------------------- | --------------------------------------------------------------------------------- |
| Push the session's own branch           | Any other branch, force, tags, other repositories, changes to `.github/workflows` |
| PR: create, view, edit, comment, checks | Merge, approve, close                                                             |
| Issue: read                             | Admin, secrets, `gh auth`, `alias`, `extension`, free `gh api`                    |

The engine itself has one more operation, which no agent session can ask for: reply in a review thread
and resolve it. The app first checks that the thread is in the branch's own pull request and that the
named bot opened it.

An agent runs `gh push` instead of `git push`. A push that changes a workflow file is refused before
it is sent: "This branch changes a workflow file. A person has to push it."

Git with the token runs only in a temporary repository of Quibo's own that borrows the workspace's
objects. No hook, config, filter or address of the workspace is read there. The address is built from
`owner/name`, which is fixed when the switch is turned on, because an agent can change the shared Git
config. If it changes, calls are refused until the switch is turned off and on. The child gets a fixed
environment and an empty config. The token is in that child's environment only, never in arguments or
a file. `GH_DEBUG`, `GIT_TRACE*` and `GIT_CURL_VERBOSE` are not passed on.

## Taking the credentials away

- **Held back by name**: `*_TOKEN`, `*_KEY`, `*_SECRET` and anything with `PASSWORD`, in any case. This
  covers `GITHUB_*TOKEN`. Secrets of the organisation and of its apps with such a name are not given to
  terminals. Copies already given are withdrawn, sealed originals stay. Settings > Secrets marks them.
  Turning the switch off gives them back.
- **Scrubbed**: the same patterns, minus an exact keep-list, are removed from the agent's environment.
  It happens in the agent's own shell after the profile was read, and again before each of its Bash
  commands. If one cannot be removed, the agent does not start.
- **Keep-list**: `ORCA_AGENT_HOOK_TOKEN` (agent status), `ORCA_PANE_KEY` (which pane it is),
  `CLAUDE_CODE_MESSAGING_TOKEN` (messages between Claude sessions), `QUIBO_SESSION_TOKEN` (the broker).
- `GH_CONFIG_DIR` is empty, `GH_TOKEN` is a text that is not a token (without it the real `gh` looks in
  the keychain), Git has no credential helper, and there is no ssh agent and no ssh key for Git.

The scripts are `clean-agent-env.sh` and `.ps1` in `src/packages/quibo-engine/hooks`. No Orca file was
changed: the app starts the agent through Orca's own functions, with the script before its command.

### What stops working while it is on

- Agents that are not Claude Code, and the Herdr runner: the engine refuses to start them.
- Agents in fish, cmd, WSL or over plain SSH, and on headless servers, which cannot seal.
- Claude Code signed in by `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` from a profile.
- Installs that need `NPM_TOKEN` or a private Git dependency, and the GitHub MCP plugin.
- Pushing Git LFS objects, and repositories that were renamed on GitHub or are not on github.com.
- After an app restart, an agent that is resumed is clean but cannot use the broker any more.

## Threats

| Threat                                                  | Answer                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------- |
| Agent prints its environment                            | The credential is not in it                                      |
| Prompt injection asks for another repository or a merge | Scope comes from the session; no such operation                  |
| Hostile repository: git hooks, config, remote URL       | A repository of Quibo's own, a fixed address                     |
| Token echoed in an error or a debug trace               | Debug variables dropped, output redacted                         |
| Another local process calls the engine                  | Needs a live session's token, and gets only that session's scope |
| Another local process calls the app                     | An id works once, and only the organisation's engine explains it |

## Limits

- **Not a sandbox.** The same user can still read the `gh` login, ssh keys, a shell profile or another
  process's memory, start a new shell that reads the profile again, or edit the switch file. A separate
  OS user or a container would be needed for that.
- An agent can still do harm inside its scope: push bad code to its own branch, write a bad comment.
- Names outside the patterns are not seen: `DATABASE_URL` with a password in it, `TOKEN`, `GITHUB_PAT`.
- Only agents that the engine starts are scrubbed. A plain terminal, or an agent a person opens, is not
  given the held back secrets but still reads the shell profile.
- A plain environment variable of an app, or a secret declared in `orca.yaml`, still reaches plain
  terminals. A step's own environment from the engine's vault is not checked at all.
- Claude Code's PowerShell tool does not run the script again before each command. The PowerShell script
  and everything else on Windows was not run.
- Triage and evaluation run Claude Code without tools, so they are not scrubbed.
- Nothing works while the app is closed; deliveries wait.
