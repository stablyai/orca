# Workspace Context

Open **Context** in Orca’s right sidebar. It follows the selected local workspace. Choose an **Agent**, then **Instructions** or **Skills**. Click a filename to open its source in Orca’s Markdown editor. It uses the same Markdown modes, tabs and save shortcut as the Files browser. Clicking the same source again selects its existing tab in the owning workspace. For symbolic links the editor checks both the file it loaded and where the link points now. If it cannot verify an alias within one second, it opens the requested path normally.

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

Context follows project links only to registered local workspaces or known user sources. It reads nested Markdown rules under `.claude/rules`, follows linked project directories inside registered local workspaces, and skips directory cycles. Linked user rule directories must stay within the user rules root. Gemini’s user settings choose the personal instruction filenames. Projects inherit those names unless their own `context.fileName` overrides them for that project. A project cannot choose which files are trusted in the user’s Gemini directory.

The two Codex choices use the same filesystem lookup. Hermes uses the default local profile. Remote and container filesystems, custom profile homes, nested skill catalogs, imported instructions and ancestors above the selected workspace are outside this demo.

## Editing a shared file outside Orca workspaces

The panel previews UTF-8 Markdown up to 128 KiB. Inline edits preserve symbolic links and check for conflicting changes before saving. The worker rejects null characters and malformed Unicode. If you add the source folder to Orca while a draft is open, reopen the row to open the native tab. Copy your draft there before discarding it in the panel. If the source disappears, the panel keeps an unsaved row so you can copy the draft. Drafts last only while the panel stays loaded.

Inline saving requires hard-link support and a file you own with a single link and ordinary Unix permissions. The worker checks access control lists with `/bin/ls -ldne` on macOS and `/usr/bin/getfacl` on Linux. It refuses replacement if it cannot verify access or match the owner, group and mode. On Windows, on Linux without `getfacl`, or for files with extra access rules, add the source folder to Orca to edit the file in its Markdown tab.

**Recovery.** Each inline save keeps the previous file in a new private `.orca-context-*/original` beside the source. An app that already had the file open can still write to that copy. The panel displays the most recent recovery path for that source after saving and when you reopen it during the same panel session. Once other editors have closed the file, check for edits you want to keep and remove the recovery directory when you no longer need it. These copies are not removed automatically.

The worker checks workspace ownership before moving the file and again before publishing. It verifies the moved file and publishes the draft only if the source path is free. The `original` name is reserved for the displaced source. If another editor recreates the path, that editor's file wins. If the process stops during a save, check the recovery directory for `original` before retrying.

## Check the example

```sh
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
```
