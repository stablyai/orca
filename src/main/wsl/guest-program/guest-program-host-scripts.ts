/** Plain POSIX sh, run by whatever `sh` the host has (dash, bash, BusyBox). */
import {
  GUEST_HELPERS_PROGRAM,
  GUEST_HISTORY_TASK_NAMES,
  GUEST_RUN_BEGAN_SUFFIX,
  GUEST_RUN_CLAIM_ENV,
  GUEST_RUN_REFUSED_EXIT_CODE,
  guestHelpersIdentity,
  type GuestHelperName,
  type GuestHistoryTaskName,
  type GuestTaskName
} from '../../../shared/runtime/guest-program'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type { GuestHelpersFile } from './guest-program-delivery'

/** Printed with the program's pid before it starts; the relays already skip anything ahead of their ready line. */
const STARTED = 'ORCA-GUEST-HELPERS'
export const GUEST_HELPERS_STARTED = new RegExp(`${STARTED} (\\d+)\\n`, 'u')

export const GUEST_HELPERS_INSTALL_FAILURES: Readonly<Record<number, GuestHelpersInstallFailure>> =
  {
    64: 'missing_tool',
    65: 'not_executable',
    66: 'checksum_mismatch',
    67: 'self_check_failed',
    68: 'transfer_failed',
    69: 'disk_full'
  }
export type GuestHelpersInstallFailure =
  | 'missing_tool'
  | 'not_executable'
  | 'checksum_mismatch'
  | 'self_check_failed'
  | 'transfer_failed'
  | 'disk_full'

const UNUSED_DAYS = 14

function assignPaths(homeDir: string, file: GuestHelpersFile): string {
  return `d="$HOME"/${quotePosixShell(homeDir)}; f="$d/${GUEST_HELPERS_PROGRAM}-${file.unpackedSha256.slice(0, 16)}"`
}

/** Runs the program in place of `fallback` when it is installed, in the same single command. */
export function guestHelperCommand(options: {
  homeDir: string
  file: GuestHelpersFile
  helper: GuestHelperName
  fallback: string
}): string {
  return [
    assignPaths(options.homeDir, options.file),
    // The date tells the cleanup that this version is in use.
    `if [ -x "$f" ]; then touch -c "$f" 2>/dev/null; echo "${STARTED} $$"; unset BUN_OPTIONS BUN_BE_BUN; exec "$f" ${options.helper}; fi`,
    options.fallback
  ].join('; ')
}

/** Ends a hung program first, or it could keep the port its replacement needs. */
export function afterHungGuestHelperCommand(options: {
  homeDir: string
  file: GuestHelpersFile
  pid: number
  fallback: string
}): string {
  return [
    assignPaths(options.homeDir, options.file),
    `[ "/proc/${options.pid}/exe" -ef "$f" ] && kill -9 ${options.pid}`,
    options.fallback
  ].join('; ')
}

export const GUEST_HELPERS_ABSENT_EXIT_CODE = 70

/** Runs the program when it is installed; the task's own arguments follow as `$1` and up. */
export function guestTaskScript(options: {
  homeDir: string
  file: GuestHelpersFile
  task: GuestTaskName
}): string {
  return [
    assignPaths(options.homeDir, options.file),
    `[ -x "$f" ] || exit ${GUEST_HELPERS_ABSENT_EXIT_CODE}`,
    'touch -c "$f" 2>/dev/null',
    `echo "${STARTED} $$"`,
    'unset NODE_OPTIONS BUN_OPTIONS BUN_BE_BUN',
    `exec "$f" ${options.task} "$@"`
  ].join('; ')
}

/** Kills a hung task; succeeds only once it is gone, so another run can never overlap it. */
export function endGuestTaskScript(homeDir: string, file: GuestHelpersFile, pid: number): string {
  return [
    assignPaths(homeDir, file),
    `runs() { [ "/proc/${pid}/exe" -ef "$f" ]; }`,
    `runs || exit 0; kill -9 ${pid}`,
    'for i in 1 2 3 4 5 6 7 8 9 10; do runs || exit 0; sleep 0.1; done; exit 1'
  ].join('; ')
}

const claimPath = (token: string): string => `c="$d/.run.${token}"`

/** Claims over a day old, but never one whose run may still be alive: its end would read as "never began". */
const REMOVE_OLD_CLAIMS = [
  `find "$d" -maxdepth 1 -name '.run.*' -mtime +0 2>/dev/null | while IFS= read -r old; do old="\${old%${GUEST_RUN_BEGAN_SUFFIX}}"`,
  'p=$(readlink "$old")',
  // Grep exits with 1 only for a command line that it could read; a reused pid has another one.
  `[ ! -d "/proc/\${p:-none}" ] || { grep -qs ${['"${old##*/.run.}"', ...GUEST_HISTORY_TASK_NAMES].map((text) => `-e ${text}`).join(' ')} "/proc/$p/cmdline"; [ $? -eq 1 ]; } || continue`,
  `rm -f "$old" "$old${GUEST_RUN_BEGAN_SUFFIX}"; done`
].join('; ')

/** Like `guestTaskScript`, but only while nobody else took this run's claim: a symlink to its pid. */
export function guestHistoryTaskScript(options: {
  homeDir: string
  file: GuestHelpersFile
  task: GuestHistoryTaskName
  token: string
}): string {
  return [
    assignPaths(options.homeDir, options.file),
    claimPath(options.token),
    `[ -x "$f" ] || exit ${GUEST_HELPERS_ABSENT_EXIT_CODE}`,
    'touch -c "$f" 2>/dev/null',
    REMOVE_OLD_CLAIMS,
    `ln -s $$ "$c" 2>/dev/null || exit ${GUEST_RUN_REFUSED_EXIT_CODE}`,
    `echo "${STARTED} $$"`,
    'unset NODE_OPTIONS BUN_OPTIONS BUN_BE_BUN',
    `export ${GUEST_RUN_CLAIM_ENV}="$c"`,
    `exec "$f" ${options.task} "$@"`
  ].join('; ')
}

export const GUEST_RUN_NEVER_BEGAN = 0
export const GUEST_RUN_ENDED = 3

/** Ends the run of `token`, or keeps one that has not started yet from starting. Any other exit code proves nothing. */
export function endGuestHistoryTaskScript(options: {
  homeDir: string
  file: GuestHelpersFile
  task: GuestHistoryTaskName
  token: string
}): string {
  const { token, task } = options
  return [
    assignPaths(options.homeDir, options.file),
    claimPath(token),
    `ln -s 0 "$c" 2>/dev/null && exit ${GUEST_RUN_NEVER_BEGAN}`,
    'p=$(readlink "$c") || exit 1',
    // The shell that takes the claim names the token; the program that replaces it names the task.
    `runs() { grep -qs ${token} "/proc/$p/cmdline" || { grep -qs ${task} "/proc/$p/cmdline" && [ "/proc/$p/exe" -ef "$f" ]; }; }`,
    'if runs; then kill -9 "$p"; for i in 1 2 3 4 5 6 7 8 9 10; do runs || break; sleep 0.1; done; runs && exit 1; fi',
    `[ -L "$c${GUEST_RUN_BEGAN_SUFFIX}" ] && exit ${GUEST_RUN_ENDED}; exit ${GUEST_RUN_NEVER_BEGAN}`
  ].join('; ')
}

/** Prints the kernel, CPU, whether this program is installed, and the `df` line of the home directory. */
export function guestHelpersProbeScript(homeDir: string, file: GuestHelpersFile): string {
  return [
    assignPaths(homeDir, file),
    'uname -s; uname -m',
    'if [ -x "$f" ]; then echo present; else echo absent; fi',
    'df -Pk "$HOME" 2>/dev/null | tail -n 1'
  ].join('; ')
}

/** Reads the gzip from stdin. Only a program with the right bytes that ran here gets its final name. */
export function guestHelpersInstallScript(options: {
  homeDir: string
  file: GuestHelpersFile
  token: string
}): string {
  const { homeDir, file, token } = options
  return [
    'umask 077',
    assignPaths(homeDir, file),
    `t="$d/.${GUEST_HELPERS_PROGRAM}.${token}"`,
    'trap \'rm -f "$t"\' EXIT',
    "trap 'exit 1' HUP INT TERM",
    'mkdir -p "$d" || exit 1',
    // Before any byte is sent: tools and an executable directory.
    'command -v gzip >/dev/null 2>&1 || exit 64',
    'if command -v sha256sum >/dev/null 2>&1; then sum() { sha256sum; }; elif command -v shasum >/dev/null 2>&1; then sum() { shasum -a 256; }; else exit 64; fi',
    `printf '#!/bin/sh\\nexit 0\\n' > "$t" && chmod 700 "$t" || exit 69`,
    '"$t" 2>/dev/null || exit 65',
    'rm -f "$t"',
    'if ! gzip -dc > "$t"; then',
    `  free=$(df -Pk "$d" 2>/dev/null | tail -n 1 | awk '{print $4}')`,
    '  [ "${free:-1024}" -lt 1024 ] && exit 69',
    '  exit 68',
    'fi',
    'got=$(sum < "$t") || exit 1',
    `[ "\${got%% *}" = ${file.unpackedSha256} ] || exit 66`,
    'chmod 700 "$t" || exit 1',
    'if command -v timeout >/dev/null 2>&1; then limit="timeout 20"; else limit=; fi',
    `[ "$($limit "$t" --identity </dev/null 2>/dev/null)" = ${quotePosixShell(guestHelpersIdentity(file.appVersion))} ] || exit 67`,
    'mv -f "$t" "$f" || exit 1',
    // Other versions nobody started for two weeks, unless one still runs.
    `for old in "$d/${GUEST_HELPERS_PROGRAM}"-* "$d/.${GUEST_HELPERS_PROGRAM}".*; do`,
    '  [ -f "$old" ] && [ "$old" != "$f" ] || continue',
    `  [ -n "$(find "$old" -prune -mtime +${UNUSED_DAYS - 1} 2>/dev/null)" ] || continue`,
    '  running=',
    '  for exe in /proc/[0-9]*/exe; do [ "$exe" -ef "$old" ] && running=1; done',
    '  [ -n "$running" ] || rm -f "$old"',
    'done',
    'exit 0'
  ].join('\n')
}
