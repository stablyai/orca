# Agent definitions as code (Q-128)

Status: design, nothing implemented.

A read-only panel that shows, for the active project, each agent's prompt, tools, skills and MCP
config as they exist in the project's files. Changes are made in those files and reviewed in PRs.

## Scope

In:

- List agents, with a detail view: prompt, model, tools, skills, MCP servers and source file links.
- Any project opened through the hub, git or plain folder.

Out: editing, creating or launching agents; reading running agents' live state; user-level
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
the top level, so this is an additive key):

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
`skills`, `mcpServers`). The body is the prompt. Other formats (another agent CLI, a factory's own
registry) get their own parser behind the same output type, added when a real project needs one.

Missing data is shown as what it means, not as empty: no `tools` key is "inherits all tools", an
unresolved skill or server name is "not found", an unparsable file is listed with its error.

## Design

- `@quibo/core` gets a pure reader: project root and config in, `AgentDefinition[]` and problems out.
- The panel renders that list. It has no write path.
- Each item links to the local file and, when the repo has a GitHub remote, to the blob on the default
  branch. A file that differs from the default branch is marked "not yet reviewed", because what an
  agent reads locally may not be what was merged.
- Refresh on open and on demand. No file watcher in the first version.
- File access goes through an injected interface, so a remote project is read on its own host. The
  first version reads local roots only and says so for remote ones.

## Security

The same reader output may later be served over the factory MCP (Q-129), so redaction happens in the
reader, not in the UI.

- Read only the configured paths, resolved inside the project root. Reject symlinks and `..` that
  escape it.
- Never read `.env*`, `settings.local.json`, `workspace.local.json` or key files, even if a glob
  matches them.
- MCP config is an allowlist of fields: server name, transport, command name, and the names of env and
  header keys. Values are never returned, `${VAR}` is never expanded, arguments are hidden, and URLs
  lose credentials, query and fragment.
- Prompts and skill text are scanned for known token shapes and replaced with `[redacted]`. This is
  best effort, not a guarantee: a secret committed in a prompt is already a leak to fix in the repo.
- Definition files are untrusted input: render as inert Markdown (no raw HTML, no remote images),
  cap file size and count, and never execute anything they name.

## Open questions for the owner

1. Are factory agents defined in Claude Code's format, or does the first real project need a second
   parser? If the latter, which format?
2. Should definitions that live outside the project root (engine checkout, `~/.claude`) appear? The
   design says no.
3. Should MCP arguments stay fully hidden, or be shown with secret-looking values masked? Hidden is
   safer.
4. Is one panel per project enough, or do you want an all-projects view?

## Task breakdown

| Task   | Work                                                                        | Done when                                       |
| ------ | --------------------------------------------------------------------------- | ----------------------------------------------- |
| Q-128a | Reader, parsers, redaction and path containment in `@quibo/core`            | Tests prove secrets and escaping paths stay out |
| Q-128b | Optional `agents` key in the hub schema                                     | A project can override the default paths        |
| Q-128c | Read-only panel with list, detail, file links and "not yet reviewed" marker | Hidden CDP screenshot on the Quibo repo         |
| Q-128d | Remote project roots                                                        | Same panel works for a project on an SSH host   |
