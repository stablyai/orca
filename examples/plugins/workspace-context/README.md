# Workspace Context

Open **Context** in Orca’s right sidebar. It follows the selected local workspace. Choose an **Agent**, then **Instructions** or **Skills**. Click a filename to open its source in Orca’s Markdown editor. It uses the same Markdown modes, tabs and save shortcut as the Files browser. Clicking the same source again selects its existing tab in the owning workspace. For symbolic links the editor checks both the file it loaded and where the link points now. A normal save from a verified tab checks the identity again on the file it writes. If checking an existing tab takes more than one second, Orca opens the selected path in its own tab.

The label describes the file you will edit. **This workspace** and **Other workspace** identify project files. **All workspaces** marks a personal source, even if a project links to it. Hover over a filename to see its path and any link destination. The inline editor shows the destination above the draft. If the source lives in another registered workspace, Orca shows its tab there. If several workspaces contain the source, Context prefers the current one, then the most specific one.

If a reused link moves or disappears, Save refuses to follow the changed link or recreate its target. Copy the draft. Open the original file in Files or select its valid row in Context. Check the path and contents before you paste and save. **Keep My Edits** accepts the current disk version as the baseline for the next save. A restored unsaved draft keeps the original file identity. If Orca cannot verify that identity, a normal save is blocked. **Overwrite** can replace the file at the current path or recreate a deleted target. Check where the link points before using it.

Before switching to an older Orca release, save or copy unsaved edits in linked tabs. Version 1.4.304 can read the draft and its content signature, but it drops the link identity check.

The manifest’s minimum Orca version (1.4.259) covers the plugin API. The native editor changes in [Orca PR #51874](https://github.com/stablyai/orca/pull/51874) include the proposed `editor.openVerified` method for development plugins. The worker sends the selected file’s device and file number to Orca. If the workspace or file changes before Orca can verify the selection, refresh the panel and select the file again.

On builds without this method, Context opens only direct paths in the native editor. If a row or workspace uses a symbolic link, save any open draft and open the original file directly in Files. Older builds can open separate tabs for two paths to the same file.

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

The two Codex choices look for skills in `.agents/skills` and `.codex/skills` under your home and the selected workspace. They also check `~/.codex/skills/.system`. Hermes uses the default local profile. Remote and container filesystems, custom profile homes, nested skill catalogs, imported instructions and ancestors above the selected workspace are outside this demo.

## Editing a shared file outside Orca workspaces

The panel previews and saves UTF-8 Markdown up to 48 KiB. This leaves room in a 64 KiB message for both paths and the request. For larger files, add the source folder to Orca and use its Markdown tab. Inline edits preserve symbolic links. The worker checks the file identity and contents against the preview. If another app replaces the file, copy the draft and reload even if the new file has the same text. The worker rejects null characters and malformed Unicode. If you add the source folder to Orca while a draft is open, reopen the row to open the native tab. Copy your draft there before discarding it in the panel. If the source disappears, the panel keeps an unsaved row so you can copy the draft. Drafts last only while the panel stays loaded.

If the workspace list is incomplete or Orca cannot inspect a workspace root, Context opens known workspace files in their tabs and limits other files to a preview. The worker checks which workspace owns the file when you open it, while preparing a save and once more when the file exchange is ready. If a workspace claims the file before the last check, the worker refuses the save and the panel keeps your draft. A rollback also checks ownership before it can exchange the two files again. The panel waits for a pending save to finish and checks ownership again before opening the native tab. A folder registered after the final ownership check cannot cancel a file exchange that is already authorized.

Closing the panel or timing out asks the worker to cancel. If it receives the request before committing the exchange, it leaves the source alone. Once it starts the exchange, it finishes checking both files and rolls back if necessary. The worker sends the result to the original panel if it is still open. After a timeout, you can continue editing or collapse the row. Save stays disabled until the worker confirms the outcome. If the notification goes missing, the panel asks for the result after a timeout and again when you reopen the row. The worker keeps the last 16 save results in memory, without the file contents. If the result is no longer available, copy your edits before discarding the draft. Check both files and their permissions, then reopen the row before retrying.

Inline saving requires a file you own with one link and ordinary Unix permissions. It uses an isolated system Python 3 process for one atomic file exchange. The source path stays present. The worker checks the owner, group, mode, access control lists and extended attributes, including security labels. It installs the new contents with owner access only. It restores group and other permissions after checking both files. Other accounts can briefly lose access. An interruption or a failed rollback can leave the new file private. Check the original file’s permissions on the recovery copy before restoring access.

- On macOS, the example uses Python from the Command Line Tools or Xcode, `/bin/ls -ldne`, `/usr/bin/xattr -slx` and a volume that supports `RENAME_SWAP`.
- On Linux, it uses `/usr/bin/python3`, `/usr/bin/getfacl` and `renameat2` with `RENAME_EXCHANGE`.
- On Windows, for files with additional access rules or when a prerequisite is missing, add the source folder to Orca and edit the file in its Markdown tab.

**Recovery.** Each successful inline save keeps the previous file in a new private `.orca-context-*/alternate` beside the source. An app that already had the file open can still write to that copy. After an interruption or rollback either file may contain the draft. Check both files before retrying. The panel keeps the latest backup path for that source during the current session. The last save error stays visible while you edit or reopen the draft. Once other editors have closed the file, check for edits you want to keep and remove the recovery directories you no longer need. The worker keeps these copies until you remove them.

## Check the example

```sh
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
```
