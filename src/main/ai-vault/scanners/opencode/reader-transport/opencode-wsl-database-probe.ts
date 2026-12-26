/** Prints `present` when the distro has a database that the reader serves; `$@` are extra paths. */
export const WSL_READER_DATABASE_PROBE = [
  'for db in "$@"; do if [ -f "$db" ]; then case "$db" in */conversation_summaries.db) brain="${db%/*}/brain"; if [ -d "$brain" ] && [ -n "$(cd "$brain" 2>/dev/null && find . -maxdepth 6 \\( -path "./*/*" ! -path "./*/.system_generated" ! -path "./*/.system_generated/*" -prune \\) -o \\( -path "./*/.system_generated/*" ! -path "./*/.system_generated/logs" ! -path "./*/.system_generated/logs/*" -prune \\) -o \\( -path "./*/.system_generated/logs/*" -type d ! -path "./*/.system_generated/logs/chunks" ! -path "./*/.system_generated/logs/chunks/*" -prune \\) -o \\( -path "./*/.system_generated/logs/chunks/*" -type d ! -path "./*/.system_generated/logs/chunks/transcript" ! -path "./*/.system_generated/logs/chunks/transcript/*" ! -path "./*/.system_generated/logs/chunks/transcript_full" ! -path "./*/.system_generated/logs/chunks/transcript_full/*" -prune \\) -o \\( -type f \\( -path "./*/.system_generated/logs/transcript.jsonl" -o -path "./*/.system_generated/logs/transcript_full.jsonl" -o \\( \\( -path "./*/.system_generated/logs/chunks/transcript/*" -o -path "./*/.system_generated/logs/chunks/transcript_full/*" \\) -iname "?*.jsonl" \\) \\) -print -quit \\) 2>/dev/null)" ]; then printf present; exit 0; fi ;; *) printf present; exit 0 ;; esac; fi; done',
  'data="${XDG_DATA_HOME:-$HOME/.local/share}/opencode"',
  'if [ -f "$HOME/.zcode/cli/db/db.sqlite" ] || [ -f "$HOME/.local/share/devin/cli/sessions.db" ]; then printf present; exit 0; fi',
  // Hermes scans the distro's ~/.hermes root and its named profiles.
  'for db in "$HOME/.hermes/state.db" "$HOME"/.hermes/profiles/*/state.db; do if [ -f "$db" ]; then printf present; exit 0; fi; done',
  // WSL discovery still enumerates the default data root independently of guest overrides.
  'for db in "$HOME/.local/share/opencode"/opencode.db "$HOME/.local/share/opencode"/opencode-*.db; do if [ -f "$db" ]; then printf present; exit 0; fi; done',
  'case "${OPENCODE_DB-}" in',
  '  :memory:) exit 0 ;;',
  '  /*) [ ! -f "$OPENCODE_DB" ] || printf present ;;',
  '  "") for db in "$data"/opencode*.db; do if [ -f "$db" ]; then printf present; break; fi; done ;;',
  '  *) [ ! -f "$data/$OPENCODE_DB" ] || printf present ;;',
  'esac'
].join('\n')
