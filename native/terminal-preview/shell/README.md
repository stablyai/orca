# Orca Terminal Preview

This folder is for scratch work. The preview uses a new home, app profile and terminal daemon. It does not import your regular tabs or agent logins. Open a new terminal here to try it.

- Run **try-vt** for 1,200 styled lines. Scroll up, switch tabs and come back.
- Run **try-vt tui** to try a full-screen display. Press Enter to return to your history.
- Run **try-vt status** after two seconds to see how many models are currently native.
- Run **try-vt fallback** for a wide character that hands this terminal to xterm.js. A resize can do that too. Start another tab for a fresh model.

Only the daemon's terminal model changes. The visible renderer still uses xterm.js. Native counters are totals across preview tabs in this daemon. A shell prompt or full-screen app may already have triggered a handoff.

Use disposable sessions. If you open a real repository, remote host or cloud service, your actions there are real. Do not connect the preview to your regular Orca host. This local build does not auto-update.
