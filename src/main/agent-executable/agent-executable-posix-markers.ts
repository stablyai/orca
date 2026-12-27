import type { AgentExecutableStaticIdentity } from '#shared/agent-launch/catalog/agent-executable-identity'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'

const SAFE_POSIX_TOOL_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
const NEWLINE = '\n'
const CARRIAGE_RETURN = '\r'

function markerArgs(markers: readonly string[]): string {
  return markers.map((marker) => `-e ${quotePosixShell(marker)}`).join(' ')
}

function fileListingLine(variable: string): string {
  return `${variable}="$( PATH=${SAFE_POSIX_TOOL_PATH}; command -p ls -dnLi "$_orca_static_target" 2>/dev/null )" || exit 1`
}

/** Resolve an absolute path variable to its physical path without losing trailing newlines; exit 1 on read error or malformed path. */
export function buildPosixPhysicalPathLines(variable: string): string[] {
  return [
    `case "$${variable}" in *'${NEWLINE}'*|*'${CARRIAGE_RETURN}'*) exit 1 ;; esac`,
    `_orca_static_phys="$( PATH=${SAFE_POSIX_TOOL_PATH}; command -p readlink -f -- "$${variable}" || exit 1; printf x )" || exit 1`,
    `case "$_orca_static_phys" in *'${NEWLINE}'x) _orca_static_phys=\${_orca_static_phys%x} ;; *) exit 1 ;; esac`,
    `case "$_orca_static_phys" in *'${NEWLINE}') _orca_static_phys=\${_orca_static_phys%'${NEWLINE}'} ;; *) exit 1 ;; esac`,
    `case "$_orca_static_phys" in *'${NEWLINE}'*|*'${CARRIAGE_RETURN}'*) exit 1 ;; esac`,
    'case "$_orca_static_phys" in /*) ;; *) exit 1 ;; esac',
    'if [ -L "$_orca_static_phys" ]; then exit 1; fi',
    `${variable}="$_orca_static_phys"`
  ]
}

/** Read-only POSIX marker checks on `$_orca_static_target`; exits 1 unless CLI and identity markers match and no reject marker appears. */
export function buildPosixStaticMarkerCheckLines(
  identity: AgentExecutableStaticIdentity
): string[] {
  const lines = [
    'if [ ! -f "$_orca_static_target" ] || [ ! -r "$_orca_static_target" ]; then exit 1; fi',
    fileListingLine('_orca_static_before')
  ]
  if (identity.rejectMarkers.length > 0) {
    lines.push(
      `( PATH=${SAFE_POSIX_TOOL_PATH}; command -p env LC_ALL=C grep -a -q -i -F ${markerArgs(identity.rejectMarkers)} -- "$_orca_static_target" 2>/dev/null )`,
      '_orca_static_reject_status=$?',
      'if [ "$_orca_static_reject_status" -ne 1 ]; then exit 1; fi'
    )
  }
  lines.push(
    `if ! ( PATH=${SAFE_POSIX_TOOL_PATH}; command -p env LC_ALL=C grep -a -q -i -F ${markerArgs(identity.cliMarkers)} -- "$_orca_static_target" 2>/dev/null ); then exit 1; fi`,
    `if ! ( PATH=${SAFE_POSIX_TOOL_PATH}; command -p env LC_ALL=C grep -a -q -i -F ${markerArgs(identity.identityMarkers)} -- "$_orca_static_target" 2>/dev/null ); then exit 1; fi`,
    fileListingLine('_orca_static_after'),
    'if [ "$_orca_static_before" != "$_orca_static_after" ] || [ ! -f "$_orca_static_target" ] || [ ! -r "$_orca_static_target" ]; then exit 1; fi'
  )
  return lines
}
