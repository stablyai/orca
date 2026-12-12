import { ANTIGRAVITY_USAGE_ROOTS } from '../../../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import type { WslSpec } from '../../../../wsl/execution/wsl-runner'

const FIND_TRANSCRIPT = [
  'find . -maxdepth 6 \\( -path "./*/*" ! -path "./*/.system_generated"',
  '! -path "./*/.system_generated/*" -prune \\) -o \\( -path "./*/.system_generated/*"',
  '! -path "./*/.system_generated/logs" ! -path "./*/.system_generated/logs/*" -prune \\)',
  '-o \\( -path "./*/.system_generated/logs/*" -type d ! -path "./*/.system_generated/logs/chunks"',
  '! -path "./*/.system_generated/logs/chunks/*" -prune \\)',
  '-o \\( -path "./*/.system_generated/logs/chunks/*" -type d',
  '! -path "./*/.system_generated/logs/chunks/transcript"',
  '! -path "./*/.system_generated/logs/chunks/transcript/*"',
  '! -path "./*/.system_generated/logs/chunks/transcript_full"',
  '! -path "./*/.system_generated/logs/chunks/transcript_full/*" -prune \\)',
  '-o \\( -type f \\( -path "./*/.system_generated/logs/transcript.jsonl" -o -path "./*/.system_generated/logs/transcript_full.jsonl"',
  '-o \\( \\( -path "./*/.system_generated/logs/chunks/transcript/*" -o -path "./*/.system_generated/logs/chunks/transcript_full/*" \\) -iname "?*.jsonl" \\) \\) -print -quit \\)'
].join(' ')

export function openCodeWslProbePaths(extraDatabasePaths: readonly string[]) {
  let extraPathsByDistro: Map<string, string[]> | null = null
  return (key: string): string[] => {
    if (!extraPathsByDistro) {
      extraPathsByDistro = new Map()
      for (const path of extraDatabasePaths) {
        const wsl = parseWslUncPath(path)
        if (!wsl) {
          continue
        }
        const distroKey = wsl.distro.toLowerCase()
        const list = extraPathsByDistro.get(distroKey) ?? []
        list.push(wsl.linuxPath)
        extraPathsByDistro.set(distroKey, list)
      }
    }
    return extraPathsByDistro.get(key) ?? []
  }
}

const USAGE_ROOTS = [...ANTIGRAVITY_USAGE_ROOTS, 'sessions/*', 'sessions/.[!.]*', 'sessions/..?*']

export function openCodeWslDatabaseProbe(
  extraGuestPaths: readonly string[],
  includeVault: boolean
): WslSpec {
  return {
    script: [
      'for home in "$@"; do',
      '  case "$home" in */.gemini) ;; *) continue ;; esac',
      `  for root in ${USAGE_ROOTS.map((name) => `"$home"/${name}`).join(' ')}; do`,
      '    [ -d "$root" ] && [ ! -L "$root" ] || continue',
      '    case "$root" in "$home"/sessions/*) [ ! -L "$home"/sessions ] || continue ;; esac',
      '    for db in "$root"/conversations/*.db "$root"/conversations/.*.db; do',
      '      [ ! -L "$root"/conversations ] || break',
      '      if [ -f "$db" ] && [ ! -L "$db" ]; then printf present; exit 0; fi',
      '    done',
      // Apply the same transcript check to summaries discovered through a home or passed directly.
      '    db="$root"/conversation_summaries.db',
      '    if [ -f "$db" ] && [ ! -L "$db" ]; then set -- "$@" "$db"; fi',
      '  done',
      'done',
      'for db in "$@"; do',
      '  [ -f "$db" ] || continue',
      '  case "$db" in',
      '    */conversation_summaries.db)',
      '      brain="${db%/*}/brain"',
      '      [ -d "$brain" ] || continue',
      `      [ -n "$(cd "$brain" 2>/dev/null && ${FIND_TRANSCRIPT} 2>/dev/null)" ] || continue ;;`,
      '  esac',
      '  printf present; exit 0',
      'done',
      ...(includeVault ? [] : ['exit 0']),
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
    ].join('\n'),
    args: extraGuestPaths,
    loginPath: 'none'
  }
}
