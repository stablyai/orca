import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { powerShellCommand } from '../../../ssh/remote-exec/ssh-remote-powershell'
import { quotePowerShellLiteral as powerShellLiteral } from '#shared/shell/launch/powershell-native-argument'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'
import * as exitedOwnerSteal from './remote-install-lock-exited-owner'
import {
  isLocalInstallOwner,
  localInstallGateStatement,
  posixLocalTakeoverEligibility,
  posixPublishLocalLock
} from './remote-install-local-gate'
import {
  posixCurrentBootIdentityAssignment,
  posixReadBootIdentity,
  posixWriteBootIdentity,
  windowsCurrentBootIdentityStatements,
  windowsReadBootIdentityStatements,
  windowsWriteBootIdentityStatement
} from './remote-install-lock-boot-identity'
import {
  posixHolderStealParts,
  type InstallLockHolderExit
} from './remote-install-lock-holder-commands'

export function acquireInstallLockParentCommand(
  host: RemoteHostPlatform,
  remoteRelayDir: string
): string {
  if (!isWindowsRemoteHost(host)) {
    return `mkdir -p ${quotePosixShell(remoteRelayDir)}`
  }
  return powerShellCommand(
    `$null = New-Item -ItemType Directory -Force -Path ${powerShellLiteral(remoteRelayDir)}`
  )
}

/** Written in the same command that acquires the lock. */
export type InstallLockOwnerFile = { fileName: string; token: string }

export function tryCreateInstallLockCommand(
  host: RemoteHostPlatform,
  lockDir: string,
  owner?: InstallLockOwnerFile,
  /** POSIX: a lock with exactly `owner`'s token is ours: an earlier create took it, its answer was lost. */
  acceptOwn = false
): string {
  if (!isWindowsRemoteHost(host)) {
    if (isLocalInstallOwner(owner)) {
      return [
        'local_gate_held=0;',
        localInstallGateStatement(host, lockDir, 'echo BUSY; exit 0', {
          required: true,
          afterLock: 'local_gate_held=1;'
        }),
        posixCurrentBootIdentityAssignment(host, 'current_boot_id'),
        posixPublishLocalLock(lockDir, owner),
        'echo OK'
      ].join(' ')
    }
    return owner
      ? posixCreateOwnedLock(host, lockDir, owner, acceptOwn)
      : [
          `if mkdir ${quotePosixShell(lockDir)} 2>/dev/null; then`,
          posixCurrentBootIdentityAssignment(host, 'current_boot_id'),
          posixWriteBootIdentity(lockDir, 'current_boot_id'),
          'echo OK; else echo BUSY; fi'
        ].join(' ')
  }
  // Older clients need the directory marker; an atomic child file arbitrates PowerShell 5.1 races.
  return powerShellCommand(
    [
      `$lock = ${powerShellLiteral(lockDir)}`,
      '$stream = $null',
      '$ownerError = $false',
      'try {',
      "if (Test-Path -LiteralPath $lock) { 'BUSY' } else {",
      '$null = New-Item -ItemType Directory -Path $lock -ErrorAction Stop',
      "$owner = Join-Path $lock '.owner'",
      '$stream = [System.IO.File]::Open($owner, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)',
      windowsWriteOwner(owner, '$stream', '$owner'),
      ...windowsCurrentBootIdentityStatements('$currentBootId'),
      windowsWriteBootIdentityStatement('$lock', '$currentBootId'),
      "'OK'",
      '}',
      `} catch { if ($ownerError -or ($_.Exception.HResult -in ${WINDOWS_DISK_FULL} -and -not (Test-Path -LiteralPath $lock))) { [Console]::Error.WriteLine($_.Exception.Message); exit ${INSTALL_LOCK_UNWRITABLE_EXIT_CODE} }; 'BUSY' } finally { if ($null -ne $stream) { $stream.Dispose() } }`
    ].join('; ')
  )
}

export function probeInstallLockExistsCommand(host: RemoteHostPlatform, lockPath: string): string {
  if (!isWindowsRemoteHost(host)) {
    return `test -e ${quotePosixShell(lockPath)} && echo LOCKED || echo OPEN`
  }
  // Accept prerelease file locks as well as directory-plus-owner locks.
  return powerShellCommand(
    `if (Test-Path -LiteralPath ${powerShellLiteral(lockPath)}) { 'LOCKED' } else { 'OPEN' }`
  )
}

export function lockAgeSecondsCommand(host: RemoteHostPlatform, lockDir: string): string {
  if (!isWindowsRemoteHost(host)) {
    return `${posixLockAgeSecondsAssignment(lockDir)} && echo "$age" || echo`
  }
  return powerShellCommand(
    [
      `$item = Get-Item -LiteralPath ${powerShellLiteral(lockDir)} -ErrorAction Stop`,
      '$mtime = ([DateTimeOffset]$item.LastWriteTimeUtc).ToUnixTimeSeconds()',
      '$now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()',
      'Write-Output ($now - $mtime)'
    ].join('; ')
  )
}

/** Backdate abandoned locks to permit immediate stale takeover. */
export function orphanInstallLockCommand(host: RemoteHostPlatform, lockDir: string): string {
  if (!isWindowsRemoteHost(host)) {
    return `touch -m -t 200001010000 ${quotePosixShell(lockDir)}`
  }
  return powerShellCommand(
    `(Get-Item -LiteralPath ${powerShellLiteral(lockDir)} -ErrorAction Stop).LastWriteTimeUtc = ` +
      '[DateTime]::SpecifyKind([DateTime]::new(2000, 1, 1), [DateTimeKind]::Utc)'
  )
}

// Replacement owner tokens let displaced holders detect takeover.
export function posixStealInstallLockCommand(
  host: RemoteHostPlatform,
  lockDir: string,
  staleAfterSeconds: number,
  owner?: InstallLockOwnerFile,
  exitedOwner?: exitedOwnerSteal.InstallLockExitedOwner,
  /** A flock-backed lock generation whose holder a probe found gone. */
  exitedHolder?: InstallLockHolderExit
): string {
  const escapedLockDir = quotePosixShell(lockDir)
  const holder = posixHolderStealParts(lockDir, owner, exitedHolder)
  const escapedStealLockPrefix = quotePosixShell(`${lockDir}.steal`)
  const localOwner = isLocalInstallOwner(owner) ? owner : undefined
  const localOwnership = localOwner
    ? posixLocalTakeoverEligibility(lockDir, localOwner, staleAfterSeconds)
    : ''
  const replaced = `if [ "$current_rebooted" = 1 ]; then echo REBOOT_OK; elif [ "$current_exited" = 1 ]; then echo EXITED_OWNER_OK;${holder.reason} else echo OK; fi;`
  return [
    ...(localOwner
      ? [
          'local_gate_held=0;',
          localInstallGateStatement(host, lockDir, 'echo BUSY; exit 0', {
            required: true,
            afterLock: 'local_gate_held=1;'
          })
        ]
      : []),
    posixCurrentBootIdentityAssignment(host, 'current_boot_id'),
    `${posixReadBootIdentity(lockDir, 'recorded_boot_id')}`,
    'rebooted=0;',
    'if [ -n "$recorded_boot_id" ] && [ -n "$current_boot_id" ] && [ "$recorded_boot_id" != "$current_boot_id" ]; then rebooted=1; fi;',
    `${posixLockIdentityAssignment(lockDir, 'lock_key')} && mtime=\${lock_key%%:*} && now=$(date +%s) && age=$((now - mtime)) || age=0;`,
    // Snapshot the generation before checking its owner. A later generation must fail the recheck.
    localOwner ? '' : localInstallGateStatement(host, lockDir, 'echo BUSY; exit 0'),
    localOwnership,
    exitedOwnerSteal.posixCheck(lockDir, exitedOwner, 'age', 'exited'),
    ...(holder.check ? [holder.check] : []),
    `if [ "\${age:-0}" -le ${staleAfterSeconds} ] 2>/dev/null && [ "$rebooted" != 1 ] && [ "$exited" != 1 ]${holder.gate}; then echo BUSY; else`,
    `steal_root=${escapedStealLockPrefix}; steal_generation=0; steal="$steal_root.$steal_generation"; owns_steal=0; lock_tombstone=;`,
    'while [ "$owns_steal" != 1 ]; do',
    `if mkdir "$steal" 2>/dev/null; then if ${posixCreateAlone('"$steal/.holder"')} 2>/dev/null; then owns_steal=1; else rmdir "$steal" 2>/dev/null; fi; break; fi;`,
    `steal_mtime=$(stat -c %Y "$steal" 2>/dev/null || stat -f %m "$steal" 2>/dev/null) && steal_now=$(date +%s) && steal_age=$((steal_now - steal_mtime)) || break;`,
    'if [ "${steal_age:-0}" -le 120 ] 2>/dev/null; then break; fi;',
    'steal_generation=$((steal_generation + 1)); steal="$steal_root.$steal_generation";',
    'done;',
    'if [ "$owns_steal" = 1 ]; then',
    `next_steal="$steal_root.$((steal_generation + 1))"; steal_id=${quotePosixShell(owner?.token ?? 'steal')}-"$$"; if ! printf '%s' "$steal_id" > "$steal/.holder" 2>/dev/null; then rm -rf -- "$steal" 2>/dev/null || true; echo BUSY; exit 0; fi;`,
    // A token that cannot be written must not cost the stale lock its place.
    ...(owner && !localOwner
      ? [
          `if ! { ${posixPrepareOwner('"$steal/.next-owner"', owner)}; } 2>/dev/null; then rm -rf -- "$steal" 2>/dev/null || true; echo BUSY; exit 0; fi;`
        ]
      : []),
    `held_mutation=; trap 'if [ "$(cat "$steal/.holder" 2>/dev/null)" = "$steal_id" ] && [ ! -e "$next_steal" ] && [ ! -L "$next_steal" ] && steal_em=$(stat -c %Y "$steal" 2>/dev/null || stat -f %m "$steal" 2>/dev/null) && steal_en=$(date +%s) && [ "$((steal_en - steal_em))" -le 100 ] 2>/dev/null; then rm -rf -- "$steal" 2>/dev/null || true; fi; rm -rf "$lock_tombstone" 2>/dev/null || true;${exitedOwnerSteal.posixRelease(exitedOwner)}' EXIT;`,
    `${posixLockIdentityAssignment(lockDir, 'current_key')} && current_mtime=\${current_key%%:*} && current_now=$(date +%s) && current_age=$((current_now - current_mtime)) || current_age=0;`,
    `${posixReadBootIdentity(lockDir, 'current_recorded_boot_id')}`,
    'current_rebooted=0;',
    'if [ -n "$current_recorded_boot_id" ] && [ -n "$current_boot_id" ] && [ "$current_recorded_boot_id" != "$current_boot_id" ]; then current_rebooted=1; fi;',
    exitedOwnerSteal.posixClaimCheck(lockDir, exitedOwner, posixLockIdentityAssignment),
    ...(holder.claimCheck ? [holder.claimCheck] : []),
    `if [ "$current_key" = "$lock_key" ] && { [ "\${current_age:-0}" -gt ${staleAfterSeconds} ] 2>/dev/null || [ "$current_rebooted" = 1 ] || [ "$current_exited" = 1 ]${holder.claim}; }; then`,
    `lock_tombstone=${escapedLockDir}.tombstone.$$.$(date +%s);`,
    `if [ ! -e "$lock_tombstone" ] && mv ${escapedLockDir} "$lock_tombstone" 2>/dev/null; then`,
    ...(localOwner
      ? [posixPublishLocalLock(lockDir, localOwner), replaced]
      : [
          `lock_made_at=$(date +%s); if mkdir ${escapedLockDir} 2>/dev/null; then`,
          ...(owner
            ? [
                `if ${LOCK_STILL_OURS} && { ${posixNameOwner('"$steal/.next-owner"', posixOwnerPath(lockDir, owner))}; } 2>/dev/null; then :; else ${posixUndoEmptyLock(lockDir)} echo BUSY; exit 0; fi;`
              ]
            : []),
          posixWriteBootIdentity(lockDir, 'current_boot_id'),
          replaced,
          'else echo BUSY; fi;'
        ]),
    'else echo BUSY; fi;',
    'else echo BUSY; fi;',
    'else echo BUSY; fi; fi'
  ].join(' ')
}

function windowsStealStalenessStatements(
  lockDir: string,
  exitedOwner?: exitedOwnerSteal.InstallLockExitedOwner
): string[] {
  return [
    `$lock = ${powerShellLiteral(lockDir)}`,
    'try {',
    ...windowsCurrentBootIdentityStatements('$currentBootId'),
    ...windowsReadBootIdentityStatements('$lock', '$recordedBootId'),
    '$rebooted = (-not [string]::IsNullOrWhiteSpace($recordedBootId)) -and (-not [string]::IsNullOrWhiteSpace($currentBootId)) -and ($recordedBootId -cne $currentBootId)',
    '$item = Get-Item -LiteralPath $lock -ErrorAction Stop',
    '$mtime = ([DateTimeOffset]$item.LastWriteTimeUtc).ToUnixTimeSeconds()',
    '$lockIdentity = "${mtime}:$($item.CreationTimeUtc.Ticks)"',
    '$now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()',
    exitedOwnerSteal.windowsCheck(exitedOwner, '($now - $mtime)', '$exited')
  ]
}

export const WINDOWS_INSTALL_LOCK_STALE = 'STALE'

/** Read-only: spares a busy lock the script upload the steal needs. The steal rechecks under its mutex. */
export function windowsInstallLockStaleProbeCommand(
  lockDir: string,
  staleAfterSeconds: number,
  exitedOwner?: exitedOwnerSteal.InstallLockExitedOwner
): string {
  return powerShellCommand(
    [
      ...windowsStealStalenessStatements(lockDir, exitedOwner),
      `if ((($now - $mtime) -le ${staleAfterSeconds}) -and (-not $rebooted) -and (-not $exited)) { 'BUSY' } else { '${WINDOWS_INSTALL_LOCK_STALE}' }`,
      "} catch { 'BUSY' }"
    ].join('; ')
  )
}

/** Over cmd.exe's command-line limit once encoded; run it with runWindowsScriptFile. */
export function windowsStealInstallLockScript(
  lockDir: string,
  staleAfterSeconds: number,
  owner?: InstallLockOwnerFile,
  exitedOwner?: exitedOwnerSteal.InstallLockExitedOwner
): string {
  return [
    ...windowsStealStalenessStatements(lockDir, exitedOwner),
    `if ((($now - $mtime) -le ${staleAfterSeconds}) -and (-not $rebooted) -and (-not $exited)) { 'BUSY' } else {`,
    '$stealRoot = "$lock.steal"',
    '$stealGeneration = 0',
    '$steal = "$stealRoot.$stealGeneration"',
    '$ownsSteal = $false',
    '$lockTombstone = $null',
    'try {',
    'while (-not $ownsSteal) {',
    'try {',
    '$stealStream = [System.IO.File]::Open($steal, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)',
    '$stealStream.Dispose()',
    '$ownsSteal = $true',
    'break',
    '} catch {',
    'try {',
    '$stealItem = Get-Item -LiteralPath $steal -ErrorAction Stop',
    '$stealMtime = ([DateTimeOffset]$stealItem.LastWriteTimeUtc).ToUnixTimeSeconds()',
    '$stealAge = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $stealMtime',
    'if ($stealAge -le 120) { break }',
    '$stealGeneration++',
    '$steal = "$stealRoot.$stealGeneration"',
    '} catch { break }',
    '}',
    '}',
    "if (-not $ownsSteal) { 'BUSY' } else {",
    '$current = Get-Item -LiteralPath $lock -ErrorAction Stop',
    '$currentMtime = ([DateTimeOffset]$current.LastWriteTimeUtc).ToUnixTimeSeconds()',
    '$currentIdentity = "${currentMtime}:$($current.CreationTimeUtc.Ticks)"',
    '$currentNow = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()',
    ...windowsReadBootIdentityStatements('$lock', '$currentRecordedBootId'),
    '$currentRebooted = (-not [string]::IsNullOrWhiteSpace($currentRecordedBootId)) -and (-not [string]::IsNullOrWhiteSpace($currentBootId)) -and ($currentRecordedBootId -cne $currentBootId)',
    ...exitedOwnerSteal.windowsClaimCheck(exitedOwner),
    `if (($currentIdentity -eq $lockIdentity) -and ((($currentNow - $currentMtime) -gt ${staleAfterSeconds}) -or $currentRebooted -or $currentExited)) {`,
    '$lockTombstone = "$lock.tombstone.$PID.$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"',
    'Move-Item -LiteralPath $lock -Destination $lockTombstone -ErrorAction Stop',
    '$successorStream = $null',
    `try { $null = New-Item -ItemType Directory -Path $lock -ErrorAction Stop; $successorOwner = Join-Path $lock '.owner'; $successorStream = [System.IO.File]::Open($successorOwner, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None); ${windowsWriteOwner(owner, '$successorStream', '$successorOwner')}; ${windowsWriteBootIdentityStatement('$lock', '$currentBootId')}; if ($currentRebooted) { 'REBOOT_OK' } elseif ($currentExited) { 'EXITED_OWNER_OK' } else { 'OK' } } catch { 'BUSY' } finally { if ($null -ne $successorStream) { $successorStream.Dispose() } }`,
    "} else { 'BUSY' }",
    '}',
    "} catch { 'BUSY' } finally {",
    'if ($ownsSteal) {',
    '$stealParent = Split-Path -Parent $stealRoot',
    '$stealLeaf = Split-Path -Leaf $stealRoot',
    'Get-ChildItem -LiteralPath $stealParent -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name.StartsWith($stealLeaf + ".", [StringComparison]::Ordinal) } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue',
    '}',
    'if ($null -ne $lockTombstone) { Remove-Item -LiteralPath $lockTombstone -Recurse -Force -ErrorAction SilentlyContinue }',
    ...exitedOwnerSteal.windowsRelease(exitedOwner),
    '}',
    '}',
    "} catch { 'BUSY' }"
  ].join('; ')
}

export function posixLockAgeSecondsAssignment(lockDir: string): string {
  return `${posixLockMtimeSecondsAssignment(lockDir, 'mtime')} && now=$(date +%s) && age=$((now - mtime))`
}

function posixLockIdentityAssignment(lockDir: string, variableName: string): string {
  const escapedLockDir = quotePosixShell(lockDir)
  return `${variableName}=$(stat -c %Y:%i ${escapedLockDir} 2>/dev/null || stat -f %m:%i ${escapedLockDir} 2>/dev/null)`
}

function posixLockMtimeSecondsAssignment(lockDir: string, variableName: string): string {
  const escapedLockDir = quotePosixShell(lockDir)
  return `${variableName}=$(stat -c %Y ${escapedLockDir} 2>/dev/null || stat -f %m ${escapedLockDir} 2>/dev/null)`
}

/** The host could not store our token, so no lock was taken; its own error is on stderr. */
export const INSTALL_LOCK_UNWRITABLE_EXIT_CODE = 78

/** Owned locks are taken over after 20 minutes at the earliest, so one made this recently is still ours. */
const LOCK_STILL_OURS = '[ "$(($(date +%s) - lock_made_at))" -lt 600 ]'

/** The token is stored before the lock exists: a full disk then leaves no lock that names nobody. */
function posixCreateOwnedLock(
  host: RemoteHostPlatform,
  lockDir: string,
  owner: InstallLockOwnerFile,
  acceptOwn: boolean
): string {
  const lock = quotePosixShell(lockDir)
  const next = quotePosixShell(`${lockDir}.owner-${owner.token}`)
  const exists = `[ -e ${lock} ] || [ -L ${lock} ]`
  const ownerPath = posixOwnerPath(lockDir, owner)
  const fail = `rm -f ${next}; exit ${INSTALL_LOCK_UNWRITABLE_EXIT_CODE};`
  return [
    'lock_made=; lock_error=;',
    `if ${exists}; then :; else`,
    `{ ${posixPrepareOwner(next, owner)}; } || { ${fail} };`,
    `lock_made_at=$(date +%s); lock_error=$(LC_ALL=C mkdir ${lock} 2>&1) && lock_made=1; fi;`,
    'if [ -n "$lock_made" ]; then',
    `lock_error=$({ ${LOCK_STILL_OURS} && ${posixNameOwner(next, ownerPath)}; } 2>&1) || {`,
    // Another process named itself first, or already let the lock go again.
    `if [ -e ${ownerPath} ] || [ ! -d ${lock} ]; then rm -f ${next}; echo BUSY; exit 0; fi;`,
    `printf '%s\\n' "$lock_error" >&2; ${posixUndoEmptyLock(lockDir)} ${fail} };`,
    posixCurrentBootIdentityAssignment(host, 'current_boot_id'),
    posixWriteBootIdentity(lockDir, 'current_boot_id'),
    'echo OK;',
    ...(acceptOwn ? posixAcceptOwn(lockDir, owner) : []),
    `else case "$lock_error" in ''|*'File exists'*) ;; *) if ${exists}; then :; else printf '%s\\n' "$lock_error" >&2; ${fail} fi;; esac;`,
    `rm -f ${next}; echo BUSY; fi`
  ].join(' ')
}

/** Read back, since a disk that fills up mid-write leaves a shorter file. `cat` names the reason; `printf` may not. */
function posixPrepareOwner(path: string, owner: InstallLockOwnerFile): string {
  const token = quotePosixShell(owner.token)
  return `printf %s ${token} | LC_ALL=C cat > ${path} && [ "$(cat ${path})" = ${token} ]`
}

/** Fails when the file exists, so one process wins it even where `mkdir` told two that they made the folder. */
function posixCreateAlone(path: string): string {
  return `(set -C; : > ${path})`
}

/** Only the process that created the owner file puts its token there, or removes it, still empty, when that fails. */
function posixNameOwner(from: string, ownerPath: string): string {
  return `${posixCreateAlone(ownerPath)} && { mv -f ${from} ${ownerPath} || { [ -s ${ownerPath} ] || rm -f ${ownerPath}; false; }; }`
}

/** `rmdir` spares a lock that holds anything. */
function posixUndoEmptyLock(lockDir: string): string {
  return `if ${LOCK_STILL_OURS}; then rmdir ${quotePosixShell(lockDir)} 2>/dev/null; fi;`
}

function posixAcceptOwn(lockDir: string, owner: InstallLockOwnerFile): string[] {
  const ours = `[ "$(cat ${posixOwnerPath(lockDir, owner)} 2>/dev/null)" = ${quotePosixShell(owner.token)} ]`
  // Renewed, so its old age invites no takeover; read again, since one may have come first.
  return [`elif ${ours} && touch -c -m ${quotePosixShell(lockDir)} && ${ours}; then echo OK;`]
}

function posixOwnerPath(lockDir: string, owner: InstallLockOwnerFile): string {
  return quotePosixShell(`${lockDir.replace(/\/+$/u, '')}/${owner.fileName}`)
}

/** ERROR_DISK_FULL and ERROR_HANDLE_DISK_FULL as HRESULTs. */
const WINDOWS_DISK_FULL = '@(-2147024784, -2147024857)'

/**
 * On failure, removes the lock and throws on. The open `.owner` handle still keeps every other
 * process out while our token goes; the folder itself goes only once it is empty.
 */
function windowsWriteOwner(
  owner: InstallLockOwnerFile | undefined,
  stream: string,
  marker: string
): string {
  return owner
    ? [
        `$token = Join-Path $lock ${powerShellLiteral(owner.fileName)}`,
        `try { [System.IO.File]::WriteAllText($token, ${powerShellLiteral(owner.token)}) } catch { $ownerError = $true; try { [System.IO.File]::Delete($token) } catch {}; try { ${stream}.Dispose(); [System.IO.File]::Delete(${marker}); [System.IO.Directory]::Delete($lock) } catch {}; throw }`
      ].join('; ')
    : '$token = $null'
}
