Orca for Windows x64 (portable)

Extract the whole folder to a writable local drive and start "Orca.exe".
Do not start app\Orca.exe directly.

Folders
  app        The application. Updates replace it.
  data       Settings and history. Updates never touch it.
  backends   Optional trusted agent CLIs. Keep this folder when upgrading.
             Examples: Codex\codex.exe, Claude\bin\claude.exe, DeepSeek\dsh.exe
             and DeepSeek\dsh-tui.exe. No agents are bundled.
             You can list local folders in backends\paths.txt, one per line.
             Relative paths start at the Orca root. Use UTF-8 and no quotes.
             Recognized folders join the app's process PATH at startup and can
             supply other commands too. Only use dedicated, trusted folders.
             Check CLI versions in Settings > Agents. Explicit commands still
             take precedence. Agent profiles and logins are managed separately.
  projects   Default location for new projects.
  workspaces Default location for new Git worktrees. Clear the setting to reset it.
             Moving the folder changes the default, not existing Git checkouts.
  .portable  The previous version, kept for rollback.

Updates
  Orca downloads and installs updates from its own update card.
  To return to the previous version, close Orca, back up data, and run in PowerShell:
    & '.\Orca.exe' --rollback
  An older version may not be able to read data written by a newer one.
  If something fails, see .portable\last-error.txt.

Good to know
  On Windows 10, Orca disables system animations for its main and secondary full
  windows to prevent flashes on maximize and restore. To keep the animations,
  set ORCA_PORTABLE_WINDOW_ANIMATIONS=1 before starting Orca.
  This copy does not register orca:// links; they keep opening an installed Orca.
  Saved credentials are encrypted for this Windows account and do not move to another PC.
  Close Orca and its terminals before moving the folder.
