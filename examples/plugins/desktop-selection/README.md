# Selection draft

Load this directory as a development plugin in a local Mac build with the Orca Computer Use helper. Review the trusted worker and its three desktop permissions. The demo has no external destination.

1. In Plugins, open Selection draft. Next to **Draft a bug report**, choose **Desktop…** and run once or assign a system shortcut. **Off** removes it. The regular **Run** button, palette, CLI, panel requests and in-app keybindings never supply a desktop activation.
2. Open a synthetic build log in another app. Use the shortcut, check the requester and click a highlighted label or drag within one window on one display. Press **T** for element text, **I** for a PNG or **O** for offline OCR. **Esc** cancels before delivery. The picker times out after 20 seconds.
3. Edit the report. Only **Send to demo worker** sends the edited text to a local handler. The image is a preview. Close with **Esc** or the window button. Disable the plugin and check that the shortcut is free again.
4. On other hosts or without the helper, open the same panel in the sidebar and type a report. Without isolated frames the plugin offers the chosen draft to its sidebar for 30 seconds.

Picking requires macOS 14 or newer, Accessibility access and, for pixels, Screen Recording access. Grants depend on code signing and macOS. Protected or unverifiable targets are refused. Each image is at most 4096 pixels per side, 4 megapixels and 720 KiB after encoding. Treat selected text and images as private data. This example takes its draft once and never writes it to disk.

A desktop command receives a short-lived `args.desktopActivation`. Use it during that invocation only. A worker is trusted Node code. Review it before installation, including how it handles content after you share it. The picker controls disclosure through Orca's API and cannot sandbox a worker.
