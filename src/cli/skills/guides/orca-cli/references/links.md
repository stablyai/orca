# Links: reviews and issues on a workspace, and who works on them

```text
ORCA reference list --worktree name:api --json
ORCA reference add https://github.com/acme/api/pull/5123 https://linear.app/acme/issue/STA-1234 --worktree name:api --json
ORCA reference add ENG-123 --reference-site <jira-site-id> --worktree name:api --json
ORCA reference remove https://github.com/acme/api/pull/5123 --worktree name:api --json
ORCA reference remove --key <key-from-list> --worktree name:api --json
ORCA worktree create --name fix --parent-worktree active --reference https://github.com/acme/api/pull/5123 --reference https://linear.app/acme/issue/STA-1234 --json
ORCA reference find STA-1234 --json
```

- Add/remove require explicit `--worktree`, including `current` or a folder selector. Add and create accept full URLs or bare Jira keys. Keys resolve on the selected execution-host Jira site; use `--reference-site <id>` from `ORCA jira connection` to choose one. Other providers require full URLs, which need no Jira authentication. A URL from a tracker Orca does not know is kept as a plain link showing its host. Ambiguous self-hosted /owner/repo/issues/N URLs and malformed GitLab /-/ routes are refused. Every input must validate and each Jira key must resolve before writing. `remove --key` also accepts opaque keys from list for URL-less entries. Source-unknown legacy links cannot match exact URLs; stored native issue keys remain searchable. Duplicate adds and absent removals do nothing; unrelated links and selection survive concurrent edits. Unsupported older hosts refuse writes.
- Repeat create `--reference` to seed links before setup/agent startup. Do not combine it with legacy `--pr`, `--issue`, `--linear-issue`, `--gitlab-issue`, or `--gitlab-mr` flags. Legacy `worktree set --pr` still appends/selects; `linkedItems` remains the worktree output field.
- Find accepts a full URL or native issue key such as `STA-1234`; no bare numbers or custom shorthand. It searches stored links across sources, not conversation text (`ORCA search`). Narrow with `--worktree` or `--repo`; optionally `--include-archived`, `--limit` (default 50 workspaces). Check `truncated` before assuming complete coverage. Remote selectors refer to the execution host; never use local `current` for a paired host.
- Find returns all known agents in each matching workspace. `linked: true` requires recorded reference/session evidence; `linked: false` means ownership is unknown. Check `liveness` (`live`, `unverifiable`, `exited`) and choose the intended agent; never infer ownership merely from workspace membership.
- Message the agent with `orchestration send` to the returned `mailbox` (`dispatch:<id>` / `orca_session_id:<id>`) when there is one, otherwise to its exact `terminal` handle. A `dispatch:<id>` mailbox means the agent is a supervised worker. A `run:<id>` targets a coordinator. Find does not send, and adding links from a shell records no agent ownership.
- A send to a finished worker's `dispatch:<id>` can start new work: Orca gives it your message as a follow-up task. To only ask, check `liveness` first.

```text
ORCA orchestration send --to <terminal-from-find> --subject 'Status' --body 'Status?' --type question --json
ORCA orchestration send --to <mailbox-from-find> --subject 'Status' --body 'Status?' --type question --json
```

## GitHub and GitLab numbers

Issue/review links: `--pr` writes the GitHub pull request number; `--gitlab-issue` and
`--gitlab-mr` write separate GitLab numbers and accept `#42` / `!77` respectively.
All numbers must be positive safe integers. The GitLab flags also accept HTTP(S) URLs
whose host/project match the workspace's stored GitLab source context or the repo's
stored remote. They never select a foreign project or fetch a review branch. Absent
flags leave links unchanged; literal `null` clears only the named link on `set` and
is refused on `create`. Folder-based repos can store numeric links, but missing
source/remote identity prevents URL validation and may leave provider links unavailable.
Old runtimes that predate these existing fields may ignore them; verify with `worktree show --json`.
