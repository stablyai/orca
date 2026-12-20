# Agent definitions as code (Q-128)

Status: implemented, except remote project roots (Q-128d). The reader is in
`src/packages/quibo/src/agent-definitions/`, the Agents panel in
`resources/plugins/launch/quibo.quibo-factory/`.

A panel that shows, for the selected project, each agent's prompt, tools, skills and MCP config as
they exist in the project's files. Agents and skills can be edited there (see Editing below); the
changes land in those files and are reviewed in PRs.

## Scope

In:

- List agents, with a detail view: prompt, model, tools, skills and MCP servers.
- List the project's skills, MCP servers and instruction files, and any read problems.
- Any project opened through the hub, git or plain folder.

Out: launching agents; reading running agents' live state; user-level
definitions under the home directory; mobile.

## Sources

Nothing is specific to one project or engine. By default the reader looks for common conventions
under the project root:

| What               | Default path                |
| ------------------ | --------------------------- |
| Agents             | `.claude/agents/*.md`       |
| Skills             | `.claude/skills/*/SKILL.md` |
| MCP servers        | `.mcp.json`                 |
| Shared instruction | `AGENTS.md`, `CLAUDE.md`    |

A project that keeps definitions elsewhere lists them in `workspace.json` (the hub schema is loose at
the top level, so this is an additive key). Each key given replaces that default; a value of the wrong
shape falls back to all defaults:

```json
{
  "agents": {
    "definitions": ["agents/*.md"],
    "skills": ["skills/*/SKILL.md"],
    "mcp": [".mcp.json"]
  }
}
```

An agent file is Markdown with optional YAML frontmatter (`name`, `description`, `model`, `tools`,
`skills`, `mcpServers`). The body is the prompt. Only this format is read. Instruction files are
listed, not shown.

Missing data is shown as what it means, not as empty: no `tools` key is "inherits all tools", no
`model` is "inherited", an unresolved skill or server name is "not found", and a file that cannot be
read or parsed is listed as a problem.

## Design

- `@quibo/core` reads a project root and config, and returns agents, skills, MCP servers,
  instruction files and problems.
- The panel renders that result. It has no write path.
- Each agent shows its file path. When `origin` is on GitHub and the file exists on the default
  branch, it also links to the blob there.
- A file that is missing from the default branch or differs from it is marked "not yet reviewed",
  because what an agent reads locally may not be what was merged. The default branch is `origin`'s;
  if none is found, there are no marks or links.
- Refresh on open and on demand. No file watcher.
- File access goes through an injected interface so that a remote project can later be read on its
  own host. Only the local implementation exists: the panel reads the folder on this computer.

## Security

The same reader output may later be served over the factory MCP (Q-129), so redaction happens in the
reader, not in the UI.

- Read only the configured paths, resolved inside the project root. Absolute, `~` and `..` patterns
  match nothing, and a symlink that resolves outside the root is skipped.
- Never read `.env*`, `settings.local.json`, `workspace.local.json`, `.npmrc`, `.netrc` or key files,
  even if a glob matches them or a symlink points to them.
- MCP config is an allowlist of fields: server name, transport, command name, and the names of env and
  header keys. Values are never returned, `${VAR}` is never expanded, arguments are hidden, and URLs
  lose credentials, query and fragment. Path segments that look like tokens are hidden, and a URL with
  `${` is redacted whole.
- Prompts and skill text are scanned for known token shapes and replaced with `[redacted]`. This is
  best effort, not a guarantee: a secret committed in a prompt is already a leak to fix in the repo.
- Definition files are untrusted input: render as inert Markdown (no raw HTML, no remote images),
  cap file size and count, and never execute anything they name. The caps are 256 KiB per file, 200
  matched paths and 20 patterns per key; the panel also clips long descriptions and prompts.

## Open questions for the owner

The first version took the choice noted on each.

1. Are factory agents defined in Claude Code's format, or does a real project need a second parser?
   Only Claude Code's format is read.
2. Should definitions that live outside the project root (engine checkout, `~/.claude`) appear? They
   do not.
3. Should MCP arguments stay fully hidden, or be shown with secret-looking values masked? They are
   hidden.
4. Is one panel per project enough, or do you want an all-projects view? The panel shows one project.

## Task breakdown

| Task   | Work                                                             | Status   |
| ------ | ---------------------------------------------------------------- | -------- |
| Q-128a | Reader, parsers, redaction and path containment in `@quibo/core` | Done     |
| Q-128b | Optional `agents` key in the hub schema                          | Done     |
| Q-128c | Read-only panel with list, detail and "not yet reviewed" marker  | Done     |
| Q-128d | Remote project roots                                             | Not done |

## Editing (Q-181)

The Agents panel can create, edit, disable and enable agent and skill files of the selected
project. The definitions above are files in a project; organisation definitions are described below.

- Disable renames `x.md` to `x.md.disabled`, so agent tools stop loading it.
- A change targets only a file the configured patterns match. Links, secret-looking names,
  files over 16 KiB (the panel's text limit) and files holding a secret are refused.
- New files go to the first configured `<folder>/*.md` or `<folder>/*/SKILL.md` pattern.
- Nothing is committed. Share a change through a pull request.

## Organisation definitions (Q-200)

The engine stores agents and skills for the whole organisation (table `definitions`, migration
0013), separately from project files. The Agents panel lists them under Organisation when an
engine URL is set.

- Owners and admins create, edit, disable and enable. Members and viewers read. Agents and
  machines cannot change them. There is no delete.
- The same limits as project files apply: slug name, 16 KiB, YAML frontmatter, no secrets.
- Saving needs the version you opened, so two editors cannot overwrite each other.
- With a central database, a save through a linked local engine goes to the central database. The local copy receives it through sync and refuses direct changes. Workflows behave the same way; ticket runner overrides stay local.
- Before each step, the Orca runner writes enabled definitions into the workspace (`.claude/skills/`, `.claude/agents/quibo-org/`). Project files win.
- A blank `name` or `description` is filled when the file is written into a run, because agents
  ignore a file without them.
