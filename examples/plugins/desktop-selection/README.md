# Selection draft

Open a local workspace in a Mac build with the Orca Computer Use helper. Load this directory as a development plugin. Review the trusted worker and its three desktop permissions. The demo has no external destination.

1. In Plugins, open Selection draft. Next to **Draft a bug report**, choose **Desktop…** and run once or assign a system shortcut. **Off** removes it. The regular **Run** button, palette, CLI, panel requests and in-app keybindings never supply a desktop activation.
2. Open a synthetic build log in another app. Use the shortcut, check the requester and click a highlighted label or drag within one window on one display. Press **T** for element text, **I** for a PNG or **O** for offline OCR. **Esc** cancels before delivery. The picker times out after 20 seconds.
3. Edit the report. Only **Send to demo worker** sends the edited text to a local handler. The image stays in the preview. Choose **Discard draft** to clear both text and image without sending. Close with **Esc** or the window button. Disable the plugin and check that the shortcut is free again.
4. On other hosts or without the helper, open the same panel in the sidebar and type a report. Without isolated frames, choose **Load selection** in an empty sidebar draft within 30 seconds of picking. A floating preview has its own window. Opening another preview keeps existing edits intact.

Picking requires macOS 14 or newer, Accessibility and Screen Recording access for every choice. Even element text requires Screen Recording so the helper can verify the window's sharing state. Only **I** and **O** capture pixels. Grants depend on code signing and macOS. Protected or unverifiable targets are refused. Each image is at most 4096 pixels per side, 4 megapixels and 720 KiB after encoding. Treat selected text and images as private data. Orca opens the window before loading plugin HTML. The panel checks for an offer on startup because a notification can arrive before it loads. The worker matches the returned `instanceId` to the requesting `panel.id`. Only that panel can retry a read. It acknowledges the draft after displaying it. The worker keeps the selection in memory for up to 30 seconds from the moment the picker returns it, including time spent opening the first window. Acknowledgement clears the copy early. The worker never writes the selection to disk.

A desktop command receives a short-lived `args.desktopActivation`. Use it during that invocation only. A worker is trusted Node code. Review it before installation, including how it handles content after you share it. The picker controls disclosure through Orca's API and cannot sandbox a worker.

## Recover a failed preview

If a floating window disappears while loading, open **Selection draft** in Plugins. Next to **Recover newest failed preview**, choose **Desktop…** and run once. The command opens a fresh window for the most recent selection whose preview failed to load. It skips slow or successful previews and leaves other drafts alone. You can retry another failure the same way. Each replacement must read the draft before the original deadline. If the draft expires while the window opens, the window has no selection. No selection goes to the sidebar during recovery.

`desktop.showPanel` confirms presentation. The worker checks `desktop.panelLoadFailed` with the original `instanceId` before requesting a new window. Orca records an initial navigation error or a rejected document such as a 404, even if the error arrives before the worker receives the ID. Orca keeps the failure metadata for up to 30 seconds from the failure. Recovery requires both that record and the unacknowledged draft. Locking, suspending or revoking the plugin clears that record.

Closing a window, cancelling, slow startup and errors in a successfully loaded page do not enable recovery. If there is no eligible draft, the command opens nothing. Acknowledgement, expiry or a worker restart removes the temporary selection. Recovery cannot restore edits from a closed window.

## Recover system shortcuts

A saved shortcut belongs to one installation. Disabling the plugin releases the shortcut. Enabling it again or approving an in-place update can restore it. After an uninstall, even on an older Orca build, assign the shortcut again. If Orca cannot verify the installation ID in the plugin data directory, it ignores that shortcut. This includes shortcuts saved before Orca recorded installation IDs.

If Orca cannot read `plugin-desktop-shortcuts.json` during uninstall, it keeps the original file and records removed plugin keys in `plugin-desktop-shortcuts.json.pending-removals` in the same profile. Quit Orca, back up both files and repair the JSON or restore read access. Leave the pending file in place. On startup Orca removes those keys from the repaired file before registering shortcuts. Assign a new shortcut explicitly after reinstalling a plugin.

If Orca cannot save a required removal or record it for recovery, uninstall stops before deleting plugin files or clearing approval. Check free space and write permissions in the profile, then retry.
