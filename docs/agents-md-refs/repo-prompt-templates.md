# Repo templates: `issueCommand` and `reviewCommand`

A repository can set one template per kind of linked work item. They are read
and stored the same way, but used differently:

| Linked item                               | Key             | What Orca does with it                  |
| ----------------------------------------- | --------------- | --------------------------------------- |
| GitHub issue, GitLab issue                | `issueCommand`  | Runs it in a terminal of the workspace. |
| GitHub pull request, GitLab merge request | `reviewCommand` | Puts it in the agent's draft prompt.    |

A GitLab issue opened from the Tasks page is the exception: its `issueCommand`
does not run (`enableIssueAutomation` is off there).

`reviewCommand` is prompt-only and is never run as a command. It applies when an
agent is selected and the user wrote no note, and replaces the usual linked-item
draft. The note Orca fills in when a review is picked (`PR #7 — title`) does not
count as the user's. The draft is never submitted for the user.
Text in the start page's task box, including a picked `#7`, is the user's own
prompt, so the template is not used there.
Without a template, the draft is `Review {{artifact_url}}`.

The naming is deliberately provider-neutral. One key covers pull requests and
merge requests, because they are the same concept on two forges; there is no
`pullRequestCommand` or `mergeRequestCommand`.

The composer reads either template after Create, on the repository's host, while
the workspace is being prepared.

## Three configuration layers

For each kind, Orca resolves the template from the first layer that has content:

1. **`<repo>/.orca/issue-command` or `<repo>/.orca/review-command`** — a
   per-user override. Orca writes it for you from Settings and adds `.orca` to
   the repository's `.gitignore`. It skips the trust gate below only while Git
   does not track it: a committed `.orca/` file, a symlink, or a nested
   repository at `.orca` is repository text and is gated like `orca.yaml`.
   A link that leads outside the repository is ignored on read and refused on
   save. Clearing is refused when `.orca` itself is such a link; when only the
   command file is, clearing removes the link and leaves its target alone
   (`src/main/workspace-hooks/issue-command-containment.ts`).
2. **`orca.yaml`, key `issueCommand:` or `reviewCommand:`** — the tracked
   project default, shared with everyone who clones the repository. Because it
   arrives from the repository rather than from you, it passes the trust gate
   below before it is used.
3. **The built-in default**, for reviews only: `Review {{artifact_url}}`. With no
   `issueCommand`, nothing runs.

A blank local override is not an empty template: clearing the field deletes the
file, so the `orca.yaml` value applies again.

For a repository on a remote Orca server, both the `.orca/` file and `orca.yaml`
are read, and the `.orca/` file written, on that server. A repository added over
plain SSH has no such route: the read reports an error, so Settings shows the
field read-only, no issue command runs, and a review gets the built-in default.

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
  echo "Linked issue: {{artifact_url}}"
reviewCommand: |
  Review !{{issue}} at {{artifact_url}} and list the risks you find.
```

## The trust gate on shared content

Anything from `orca.yaml` or a committed `.orca/` file is repository text, so
Orca asks before using it. The dialog shows the exact content and says what will
happen: `issueCommand` runs on your machine, `reviewCommand` becomes the prompt
Orca sends the agent. Declining a review template leaves the usual draft with
the link.

Always trust covers both kinds, as for setup and archive scripts
(`src/renderer/src/runtime/repo-hooks/hook-script-confirmation.ts`). Any other
approval covers only that kind and that exact text, so approving a review
template never approves running anything.

## Remote hosts running an older Orca

A client can be paired with a remote Orca host that predates `reviewCommand`.
Reading the review template from such a host fails, and Orca falls back to the
built-in `Review {{artifact_url}}` — a local constant, never repository text.
Saving a review override against such a host surfaces an error rather than
writing to `.orca/issue-command`.

## Where this lives in the app

Settings → project → Hooks & cleanup has one field per kind, "Custom GitHub
issue command" and "Custom review command". Each edits that repository's local
`.orca/` override; leaving it blank uses the `orca.yaml` value.
