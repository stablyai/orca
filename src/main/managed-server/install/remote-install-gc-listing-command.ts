import { remoteInstallListingRegexSource } from './remote-install-model'
import type { RemoteInstallModel } from './remote-install-model'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { isWindowsRemoteHost } from '../../ssh/remote-host/ssh-remote-platform'
import { powerShellCommand } from '../../ssh/remote-exec/ssh-remote-powershell'
import { quotePowerShellLiteral as powerShellLiteral } from '../../../shared/shell/launch/powershell-native-argument'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'

export const MAX_REMOTE_INSTALL_GC_LISTING_ENTRIES = 64

/** Scope both listing glob and validation regex by install model so topod GC never even receives legacy relay directory names. */
export function listRemoteInstallBaseDirsCommand(
  host: RemoteHostPlatform,
  baseDir: string,
  model: RemoteInstallModel
): string {
  const namePattern = remoteInstallListingRegexSource(model)
  if (!isWindowsRemoteHost(host)) {
<<<<<<< HEAD
    const statusPrefix = '__TOPO_RELAY_GC_FIND_STATUS__'
=======
    // No awk: minimal distros ship none (#65477). A failed find lists nothing, so GC keeps everything.
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
    return [
      `base=${quotePosixShell(baseDir)}; [ -d "$base" ] || exit 0;`,
      `found=$(find "$base" -mindepth 1 -maxdepth 1 -type d -name '${model.dirPrefix}-*' -print) || exit 1;`,
      `names=$(printf '%s\\n' "$found" | while IFS= read -r name; do [ -z "$name" ] || printf '%s\\n' "\${name##*/}"; done |`,
      `LC_ALL=C grep -E -- '${namePattern}'); [ "$?" -le 1 ] || exit 1;`,
      `count=0; printf '%s\\n' "$names" | while IFS= read -r name; do`,
      `[ -n "$name" ] || continue; [ "$count" -lt ${MAX_REMOTE_INSTALL_GC_LISTING_ENTRIES} ] || break;`,
      `printf '%s\\n' "$name"; count=$((count + 1)); done`
    ].join(' ')
  }
  return powerShellCommand(
    [
      "$ErrorActionPreference = 'Stop'",
      `$base = ${powerShellLiteral(baseDir)}`,
      'if (Test-Path -LiteralPath $base -PathType Container) {',
      // PowerShell single-quoted strings already preserve regex backslashes.
      `Get-ChildItem -LiteralPath $base -Directory -Filter '${model.dirPrefix}-*' -ErrorAction Stop | Where-Object { $_.Name -match '${namePattern}' } | Select-Object -First ` +
        `${MAX_REMOTE_INSTALL_GC_LISTING_ENTRIES} | ForEach-Object { $_.Name }`,
      '}'
    ].join('\n')
  )
}
