# Repo prompt templates: `issueCommand` and `reviewCommand`

A repository can supply the prompt Orca hands the agent when a workspace is
created from a linked work item and the user typed no note of their own. There
are two templates, chosen by what the workspace is linked to:

| Linked item                               | Key             | Built-in default            |
| ----------------------------------------- | --------------- | --------------------------- |
| GitHub issue, GitLab issue                | `issueCommand`  | `Complete {{artifact_url}}` |
| GitHub pull request, GitLab merge request | `reviewCommand` | `Review {{artifact_url}}`   |

The naming is deliberately provider-neutral. One key covers pull requests and
merge requests, because they are the same concept on two forges; there is no
`pullRequestCommand` or `mergeRequestCommand`.

`issueCommand` does double duty. When the user picked an agent and typed no
note, it becomes the agent's draft prompt and is not run. Otherwise (a note, or
no agent) Orca runs it as a shell command in a terminal of the new worktree. It
is never used both ways for one workspace. `reviewCommand` is prompt-only and is
never executed as a command.

The composer reads the template after Create, on the repository's host, while
the workspace is being prepared. The draft is never submitted for the user.

## Three configuration layers

For each kind, Orca resolves the template from the first layer that has content:

1. **`<repo>/.orca/issue-command` or `<repo>/.orca/review-command`** — a
   per-user override. Orca writes it for you from Settings and adds `.orca` to
   the repository's `.gitignore`. It skips the trust gate below only while Git
   does not track it: a committed `.orca/` file, a symlink, or a nested
   repository at `.orca` is repository text and is gated like `orca.yaml`.
2. **`orca.yaml`, key `issueCommand:` or `reviewCommand:`** — the tracked
   project default, shared with everyone who clones the repository. Because it
   arrives from the repository rather than from you, it passes the trust gate
   below before it is used.
3. **The built-in default** in the table above.

A blank local override is not an empty template: clearing the field deletes the
file, so the `orca.yaml` value applies again.

For a repository on a remote Orca server, both the `.orca/` file and `orca.yaml`
are read, and the `.orca/` file written, on that server. A repository added over
plain SSH has no such route: the read reports an error, so Settings shows the
field read-only and the agent gets the built-in default.

## Tokens

Both templates substitute the same two tokens:

- `{{artifact_url}}` — the linked item's URL.
- `{{issue}}` — the linked item's number. It is the issue number for an issue
  and the pull or merge request number for a review; there is no separate token
  for the latter.

## Example `orca.yaml`

```yaml
scripts:
  setup: |
    pnpm install
issueCommand: |
  Complete {{artifact_url}}
reviewCommand: |
  Review !{{issue}} at {{artifact_url}} and list the risks you find.
```

## The trust gate on shared content

Anything from `orca.yaml` or a committed `.orca/` file is repository text. For a
prompt template that text becomes an autonomous agent's instructions, so Orca
asks before using it. The dialog names the kind, shows the exact content, and
states what will actually happen: run on your machine, or become the prompt
Orca sends the agent. Declining drops the template and leaves the plain
linked-URL draft.

Always trust, or an approved script, covers both kinds, as for setup and archive
scripts (`src/renderer/src/runtime/repo-hooks/hook-script-confirmation.ts`). The
reverse does not hold: approving text as a prompt never approves running it, so
issue text used as a prompt is recorded as `issuePrompt`, not `issueCommand`.

## Remote hosts running an older Orca

A client can be paired with a remote Orca host that predates `reviewCommand`.
Reading the review template from such a host fails, and Orca falls back to the
built-in `Review {{artifact_url}}` — a local constant, never repository text.
Saving a review override against such a host surfaces an error rather than
writing to `.orca/issue-command`.

## Where this lives in the app

Settings → repository → Repository Hooks has one field per kind, "Custom GitHub
issue command" and "Custom review command". Each edits that repository's local
`.orca/` override; leaving it blank uses the `orca.yaml` value.
