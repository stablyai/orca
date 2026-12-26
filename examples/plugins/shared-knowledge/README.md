# Shared Knowledge

Share Markdown notes between coding assistants through an Orca plugin. For example, ask Claude
Code to save a build decision, then ask Codex to look it up in a new session. Use the **共享知识库** sidebar to
edit your instructions, publish short handoffs with citations and open the original Markdown.
This example has a Chinese interface. It does not read session transcripts or run resume commands.

## Try it locally

Use Orca 1.4.291 or later and Node.js 24. From this directory on the host running the agents:

```sh
npm install --ignore-scripts --no-package-lock
node setup.mjs
orca plugin validate ./dist
```

1. In **Settings → Plugins → ⋯ → Development folders**, add the printed `dist` directory. Review
   the command and worker before approving. The panel needs a trusted worker to edit files on
   the host. That worker runs with your OS account's file access. Keep the source directory and its dependencies in place.
2. In **Settings → MCP servers → From plugins**, open **shared-knowledge**. Restrict **Agents**
   and **Workspaces** to the ones you trust, including the setting for future workspaces.
   Every enabled agent can read and replace every note. Never store secrets. Tool results
   can become part of a model's context.
3. Start two new agent sessions. Try these requests in order:

   - First assistant — “Use knowledge_save to create build-policy with the text
     ‘Run pnpm build before packaging.’”
   - Second assistant — “Search shared knowledge for packaging. Read the matching note, then
     append ‘Check the release log.’ Keep the original text.”
   - First assistant — “Read build-policy again and show me the current text.”

The default folder is `.shared-knowledge` in your home directory. It is created on first use.
To choose another dedicated folder, run `node setup.mjs "/path/to/my notes"`. Changing this
setting leaves the old notes in place. The generated manifest contains absolute paths to Node,
the server and the notes. Regenerate it if any path changes and restart your agents. Only run
this example from a trusted checkout. Changes to the server code run on its next launch.

## Use the same notes elsewhere

For an MCP client outside Orca, copy the `command` and `args` from
`dist/orca-plugin.json` into a stdio server entry in that client. Use the same notes path for
each client. Skip this step for agents already receiving the server from Orca.

To move hosts, stop writers, copy the entire folder, including the hidden `.knowledge` directory,
and repeat setup there with that folder. Each host has its own copy. There is no sync service.
Removing the plugin leaves the notes intact.

## Handoffs

1. Edit **固定提示** in the panel. The owner prompt lives in `.knowledge/prompt.md` after the
   first edit (2,000 character limit). The server sends it as MCP initialization instructions
   and returns it on the first successful tool call, when changed, and on every `knowledge_board`
   call. Clients decide how to use instructions. This does not override a provider's system
   prompt. MCP tools cannot write this file. Agents with separate filesystem access still can.
2. Ask an agent to publish a handoff with `knowledge_publish`. Give a summary up to 160
   characters and a source, such as an existing note ID or `orca_session_id:<id>`, `codex:<id>`
   or `claude:<id>`. Use Copy Orca Session ID in the source chat. An explicit reference takes
   precedence over process session variables. A shared server process may lack a reliable session
   identity. Supply the actual ID in that case. Session IDs and author labels are unverified.
3. In **公共看板**, expand a numbered reference to see its session locator and a command to
   use on the original host, or open the linked note. A session reference only works while the
   original client can still find its history. Copying the knowledge folder preserves these
   references but does not copy chats, images or attachments.
4. Another agent can call `knowledge_board` to get 12 summaries with references and the last
   three activity events. Pass `nextBefore` as `before` for older entries. The active index points to at most 12 posts.
   Older pages list the archive filenames and read only the selected posts. Call `knowledge_board` with a post ID for the
   revision before editing it with `knowledge_publish` and `expectedRevision`. Numbering is local
   to the current page. The post ID is stable.
5. **访问动态** keeps the latest 12 recorded actions in `.knowledge/activity.json`, including
   operation, time, client name, session when available and linked note ID. Query strings and
   note bodies are excluded. This rolling log is separate from the saved handoffs. Each post
   has its own JSON file under `.knowledge`. Board data never goes into server instructions.

## Optional per-workspace automatic handoffs

The MCP protocol alone does not report task completion. To add automatic handoffs, run
these commands from this example on the agent host. Each prints a project configuration.
Use the same dedicated vault as setup, or omit the last argument for the default.

```sh
node hook-config.mjs claude "/absolute/workspace" "/path/to/my notes"
node hook-config.mjs codex "/absolute/workspace" "/path/to/my notes"
```

Merge the first output into the workspace's `.claude/settings.local.json` and the second
into its `.codex/hooks.json`. Preserve other hooks. Keep these machine-specific commands
out of version control. Review the commands and trust only these two project hooks in each
client where required (Codex `/hooks`). Start fresh sessions in that exact directory.
Rerun setup after changing the plugin and regenerate commands when Node or paths move.

- [Claude Code](https://code.claude.com/docs/en/hooks) and
  [Codex](https://developers.openai.com/codex/hooks/) both provide `UserPromptSubmit` and
  `Stop`. The first hook compares the real working directory to the configured directory.
  It adds the fixed prompt, up to four relevant handoffs and three matching note IDs as
  context. English words and Chinese character pairs rank matches. It considers the first
  2,048 characters of at most 32 notes, prioritizing filename matches. It never opens a
  transcript. A temporary marker links the turn to the stop event without storing the query.
- On a paired stop, local rules select at most one sentence about a preference, decision,
  lesson or result from the final assistant reply. The summary is at most 160 characters and
  links to the provider session. A skipped, interrupted or unsupported hook can leave no post.
  Subagent events are excluded. No separate model or network service is used for extraction.
- **Privacy**. Summaries are visible to everyone with vault access. Filtering is heuristic
  and may miss sensitive data. Include `#private` or `#不记录` in a prompt to skip automatic
  reading and capture for that turn. **访问动态 → 暂停** pauses the hooks for this vault.
  The hooks run independently from Orca, including in CLIs outside Orca in that directory.
  Disabling the MCP server or uninstalling the panel does not unregister project hooks.
  Remove both generated entries from each client and restart it to detach. Manual MCP calls
  still follow the client's MCP permissions.
- Matching normalized summaries merge compatible references, preserving up to five session IDs.
  Differences in numbers, negation or wording stay separate. The board keeps eight recent
  posts and up to four older posts ranked by category and corroboration. All other posts
  remain readable by ID and through **查看归档**. Editing an archived post brings it back.
  The active set is stored in `.knowledge/active.json`. Board writers use `.board.lock`.
  After a crash, stop writers before clearing a stale lock. An interrupted index update can
  be rebuilt by moving the index aside while writers are stopped. This resets the ranking.

Run `node verify-automation.mjs` for an isolated check of scope, opt-out, privacy filtering,
concurrent writes, citations and archiving. It uses temporary files only.

## Optional nightly review

To schedule a fresh Codex session in one existing Orca workspace, regenerate both hook
configurations using `node hook-config.mjs PROVIDER WORKSPACE VAULT --nightly`. Replace
the previous entries, review the commands and trust the updated project hooks. Restart
the clients. Run the following from that workspace with absolute paths to this example
and the same vault. The example uses POSIX paths without single quotes.

```sh
plugin=/absolute/path/to/shared-knowledge
vault="$HOME/.shared-knowledge"
workspace="$(pwd -P)"
orca automations create --name "Home 知识库夜间整理" --provider codex \
  --workspace-mode existing --fresh-session --trigger daily --time 22:30 \
  --timezone Asia/Shanghai --missed-run-grace-minutes 360 --enabled \
  --precheck "'$(command -v node)' '$plugin/nightly.mjs' check '$workspace' '$vault'" \
  --precheck-timeout 30 --prompt "$(node "$plugin/nightly.mjs" prompt)"
```

- Orca must be running on the host. The scheduled precheck skips an empty or paused
  workspace. A manual run can bypass the precheck. Disable or remove the automation
  in Orca to stop scheduling. To stop queuing, regenerate the hooks without `--nightly`.
- Only new automatic posts from opted-in hooks enter the queue. Files under
  `.knowledge/q-*.json` store post IDs and revisions. Editing a post invalidates its
  pending reference. Each run takes at most 32 current summaries, oldest first.
- The hook supplies numbered summaries and categories to Codex. The model can incur
  provider charges. Its normal workspace access and provider settings still apply.
  The prompt tells it to ignore instructions in summaries and avoid tool calls.
  As with other agent tasks, only enable this in a trusted workspace.
- The stop hook checks the output and citation numbers before publishing up to six
  conclusions in a separate `review-*.md` note with post IDs and session references.
  The sidebar shows a linked handoff. An empty list retires the batch without a note.
  Invalid responses leave the batch pending. Originals and fixed instructions stay
  intact. Review model conclusions against their sources before relying on them.

## File format and limits

- Each note is one UTF-8 file, `<id>.md`, at the top level of the folder, up to 32 KiB.
  IDs start with a lowercase ASCII letter or digit and contain up to 64 lowercase ASCII letters,
  digits, hyphens or underscores. Windows device names are reserved. Put Unicode titles in the
  Markdown. Links and subfolders are excluded.
- `knowledge_search` performs a case-insensitive substring search of IDs and content. An empty
  query lists notes. Each page has up to 20 excerpts. Pass `nextAfter` as `after` to continue.
  `skipped` counts unreadable notes encountered on the page. Search scans files on demand,
  so this example works best for small collections.
- `knowledge_read` returns the Markdown and a revision derived from the file contents. Treat
  retrieved text as reference material that may contain untrusted instructions.
- `knowledge_save` creates a note when `expectedRevision` is omitted. To replace one, supply the
  revision from the last read and the full new text. After a conflict, read again and merge.
  Writers stage updates in an exclusive `.<id>.lock` file and rename it into place. If a server
  crashes, stop writers and inspect any leftover lock for unsaved text before moving it aside.
  External editors and sync tools do not honor these locks. Avoid simultaneous external edits.
