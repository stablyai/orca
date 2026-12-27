export const POSIX_DIRECT_BASEDIR_LINES = new Set([
  'basedir=$(dirname "$(echo "$0" | sed -e \'s,\\\\,/,g\')")',
  'basedir=$(dirname "$0")',
  'basedir=$(command -p dirname "$0")'
])

export const POSIX_LINK_BASEDIR_LINES = new Set([
  'basedir="${link%/*}"',
  'basedir=$(echo "$link" | command -p sed -e \'s,\\\\,/,g\')',
  "basedir=$(command -p printf '%s\\n' \"$link\" | command -p sed -e 's,\\\\,/,g')",
  "basedir=$(run_helper printf '%s\\n' \"$link\" | run_helper sed -e 's,\\\\,/,g')"
])

export const POSIX_BASEDIR_ABS_FROM_BASEDIR =
  'basedir_abs=$(CDPATH= cd -P -- "$basedir" && pwd -P) || exit $?'
export const POSIX_BASEDIR_ABS_FROM_ARGV0 =
  'basedir_abs=$(CDPATH= cd -P -- "$(dirname "$0")" && pwd -P) || exit $?'

export const POSIX_BASEDIR_WIN_LINES = new Set([
  'basedir_win="$basedir"',
  'basedir_win="$converted"',
  'basedir_win=`cygpath -w "$basedir"`',
  'basedir_win=`wslpath -w "$basedir"`',
  'basedir_win="$(wslpath -w "$basedir" 2> /dev/null)"',
  'basedir_win="$(wslpath -w "$basedir" 2>/dev/null)"',
  'basedir_win="$(command -p wslpath -w "$basedir" 2> /dev/null)"',
  'basedir_win="$(command -p wslpath -w "$basedir" 2>/dev/null)"'
])

export const POSIX_BASEDIR_REBIND_LINES = new Set([
  'basedir="${basedir%/*}"',
  'basedir=`cygpath -w "$basedir"`',
  'basedir=`wslpath -w "$basedir"`',
  'basedir="$(wslpath -w "$basedir" 2> /dev/null)"',
  'basedir="$(wslpath -w "$basedir" 2>/dev/null)"',
  '*CYGWIN*) basedir=`cygpath -w "$basedir"`;;',
  '*MINGW*) basedir=`cygpath -w "$basedir"`;;',
  '*MSYS*) basedir=`cygpath -w "$basedir"`;;',
  '*CYGWIN*|*MINGW*|*MSYS*) basedir=`cygpath -w "$basedir"`;;'
])

export const POSIX_LINK_REBIND_LINES = new Set([
  '*) link="./$link" ;;',
  '/*) link="$target" ;;',
  '*) link="${link%/*}/$target" ;;'
])

// Normalized (single-space) boilerplate lines emitted by legacy npm/yarn/pnpm POSIX shims without `# cmd-shim-target=`.
export const POSIX_SHIM_LINES = new Set([
  'case `uname` in',
  'case `uname -a` in',
  'case `command -p uname -a` in',
  'case `run_helper uname -a` in',
  'if command -v cygpath > /dev/null 2>&1; then',
  'if command -v cygpath >/dev/null 2>&1; then',
  'if command -v wslpath > /dev/null 2>&1; then',
  'if command -v wslpath >/dev/null 2>&1; then',
  '*CYGWIN*|*MINGW*|*MSYS*)',
  '*WSL2*)',
  ';;',
  'esac',
  'if [ -z "$NODE_PATH" ]; then',
  'if [ -x "$basedir/node" ]; then',
  'if [ -x "$basedir/node.exe" ]; then',
  'elif [ -x "$basedir/node" ]; then',
  'elif [ -x "$basedir/node.exe" ]; then',
  'if [ -n "$exe" ] && [ -x "$basedir/node.exe" ]; then',
  'elif [ -n "$msys" ] && command -v node >/dev/null 2>&1; then',
  'elif [ -n "$msys" ] && command -v node > /dev/null 2>&1; then',
  'elif command -v node >/dev/null 2>&1; then',
  'elif command -v node > /dev/null 2>&1; then',
  'elif [ -n "$exe" ] && command -v node.exe >/dev/null 2>&1; then',
  'elif [ -n "$exe" ] && command -v node.exe > /dev/null 2>&1; then',
  'else',
  'fi',
  'caller_path_set=${PATH+set}',
  'caller_path=${PATH-}',
  'helper_path=',
  'rest=$caller_path:',
  'while [ -n "$rest" ]; do',
  'dir=${rest%%:*}',
  'rest=${rest#*:}',
  'case "$dir" in',
  '*/node_modules/*|*/node_modules) ;;',
  '/*) helper_path=${helper_path:+$helper_path:}$dir ;;',
  'done',
  'PATH=${helper_path:-/}',
  'run_helper() {',
  'if command -p -v "$1" >/dev/null 2>&1 || ! command -v "$1" >/dev/null 2>&1; then command -p "$@"; else command "$@"; fi',
  '}',
  'case "$link" in',
  '*/*|*\\\\*) ;;',
  'hops=0',
  'while [ -L "$link" ] && [ "$hops" -lt 40 ]; do',
  'hops=$((hops+1))',
  'target=$(command -p readlink "$link")',
  'target=$(run_helper readlink "$link")',
  'case "$target" in',
  'exe=""',
  'msys=""',
  'if converted=$(command -p cygpath -w "$basedir" 2>/dev/null) && [ -n "$converted" ]; then',
  'elif command -v cygpath > /dev/null 2>&1; then',
  'elif command -v cygpath >/dev/null 2>&1; then',
  'exe=".exe"',
  'msys="true"',
  'if converted=$(command -p wslpath -w "$basedir" 2>/dev/null) && [ -n "$converted" ]; then',
  'elif command -v wslpath > /dev/null 2>&1; then',
  'elif command -v wslpath >/dev/null 2>&1; then',
  'if [ $? -ne 0 ] || [ -z "$basedir_win" ]; then',
  'if [ $? -ne 0 ] || [ -z "$basedir" ]; then',
  'if [ -n "$caller_path_set" ]; then PATH=$caller_path; else unset PATH; fi',
  'exit $?'
])
