# Workspace Context

Open **Context** in Orca’s right sidebar. It follows the selected local workspace. Choose an **Agent**, then **Instructions** or **Skills**. Click a filename to open its source in Orca’s Markdown editor. It uses the same Markdown modes, tabs and save shortcut as the Files browser. Clicking the same source again selects its existing tab, including any unsaved edits.

**This workspace** marks a project entry. **All workspaces** marks a user-level entry shared across workspaces. Hover over a filename to see its entry path. Context follows symbolic links to the original Markdown file. If the source lives in another registered workspace, Orca shows its tab there. If several workspaces contain the source, Context prefers the current one, then the most specific one.

## Run the demo

Use this opt-in example in the Orca desktop app. Enable plugins in Orca, then run these commands from this directory in a terminal connected to Orca. Each user approves their own copy.

```sh
orca plugin dev load .
orca plugin open local.workspace-context --panel context
```

The first command prints the development-folder grant and the approval command when consent is needed. Workspace Context runs a Node worker under your account. Workspace read access locates local sources. Workspace write access opens their editor tabs and shows the owning workspace.

## What the demo inspects

Context reads the signed-in operating system user’s home directory and the selected workspace. It checks standard Markdown locations for Claude Code, Codex CLI, Codex in Orca, Gemini CLI, Grok Build and Hermes. A workspace with no matching files shows an empty list. Rows identify files found on disk. Runtime installation, skill enablement, trust, plugin catalogs, host-injected prompts, conditional rules and session reads require separate evidence. Agent versions and settings can change which files load. For example, current Claude Code defaults to project AGENTS.md as a fallback for CLAUDE.md files. The example checks that fallback within the selected folder. [Claude Code project instruction rules](https://code.claude.com/docs/en/memory#when-claude-code-reads-agentsmd).

Context follows project links only to registered local workspaces or known user sources. It reads nested Markdown rules under `.claude/rules` and skips directory cycles. The configured Gemini `context.fileName` applies to user and project files.

The two Codex choices use the same filesystem lookup. Hermes uses the default local profile. Remote and container filesystems, custom profile homes, nested skill catalogs, imported instructions and ancestors above the selected workspace are outside this demo.

When no registered local workspace contains a shared source, the panel keeps it editable inline. This fallback supports UTF-8 Markdown up to 128 KiB, preserves symbolic links, and checks for conflicting changes before saving. It rejects null characters and malformed Unicode before moving the original. Inline saving requires a filesystem that supports hard links. It refuses to edit an existing hard-linked source. Add the source folder to Orca to use the native Markdown editor for that file.

During a save, the worker briefly moves the original into a private `.orca-context-*` directory beside it. It verifies the moved file and publishes the draft only if the source path is still free. If another editor recreates the path, that editor’s file wins and the worker reports the recovery path. If the process stops during this operation, check the adjacent directory for `original` before retrying.

```sh
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
```
