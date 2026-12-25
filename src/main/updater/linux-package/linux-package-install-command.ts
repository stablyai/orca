import { quotePosixShellDoubleQuotedApostrophe as quote } from '../../../shared/shell/launch/shell-argument-quoting'
import { statSync } from 'node:fs'
import path from 'node:path'
import type { LinuxRootPackageType } from '../../../shared/updater/update-status-types'

// User-writable PATH entries cannot be trusted for privileged package installation.
const TRUSTED_EXECUTABLE_DIRECTORIES = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']

type PackageManagerStep = { name: string; args: string[] }
/** Steps run in order under one shell line; all must resolve or the candidate is skipped. */
type PackageManagerCandidate = PackageManagerStep[]

// Why: a same-version install is a no-op even when a failed attempt left the files damaged
// (dnf4, dnf5, yum, apt, zypper, rpm), so every candidate must also repair that state.
const DEB_PACKAGE_MANAGERS: PackageManagerCandidate[] = [
  [
    // Only file: reads need root for the private staging directory. Network methods stay sandboxed.
    // --reinstall also installs when absent and upgrades when older, so it replaces a bare install.
    {
      name: 'apt',
      args: ['-o', 'Binary::file::APT::Sandbox::User=root', 'install', '--reinstall', '--']
    }
  ],
  // dpkg -i re-unpacks unconditionally, so it needs no repair flag.
  [{ name: 'dpkg', args: ['-i', '--'] }]
]

// These tools lack -- support; absolute package paths prevent option injection.
// dnf/yum repair first: `reinstall` fixes a damaged same-version install, `install` covers absent and
// older. `;` not `||`: dnf5 exits 0 with nothing to reinstall, so `||` would skip the install.
const RPM_PACKAGE_MANAGERS: PackageManagerCandidate[] = [
  // -f already reinstalls a damaged same-version package, and install still upgrades.
  [{ name: 'zypper', args: ['--no-refresh', 'install', '--allow-unsigned-rpm', '-f'] }],
  [
    { name: 'dnf', args: ['reinstall'] },
    { name: 'dnf', args: ['install'] }
  ],
  [
    { name: 'yum', args: ['reinstall'] },
    { name: 'yum', args: ['install'] }
  ],
  // rpm -Uvh refuses an already-installed version; --replacepkgs makes it re-unpack anyway.
  [{ name: 'rpm', args: ['-Uvh', '--replacepkgs'] }]
]

export type LinuxPackageInstallCommandResult =
  | { ok: true; command: string }
  | { ok: false; reason: 'no-sudo' | 'no-package-manager' | 'invalid-package-path' }

export function resolveTrustedExecutable(name: string): string | null {
  for (const directory of TRUSTED_EXECUTABLE_DIRECTORIES) {
    const candidate = path.posix.join(directory, name)
    try {
      const stats = statSync(candidate)
      if (stats.isFile() && (stats.mode & 0o111) !== 0) {
        return candidate
      }
    } catch {}
  }
  return null
}

/** Repackaged installs can inherit a deb/rpm marker without a matching package manager. */
export function hasTrustedPackageManagerFor(packageType: LinuxRootPackageType): boolean {
  const candidates = packageType === 'deb' ? DEB_PACKAGE_MANAGERS : RPM_PACKAGE_MANAGERS
  return candidates.some((candidate) =>
    candidate.every((step) => resolveTrustedExecutable(step.name) !== null)
  )
}

/** Produces a command for the user to run and confirm in their terminal. */
export function buildLinuxPackageInstallCommand(
  packageType: LinuxRootPackageType,
  packagePath: string,
  expectedDigest: Buffer,
  size: number
): LinuxPackageInstallCommandResult {
  if (!path.isAbsolute(packagePath)) {
    return { ok: false, reason: 'invalid-package-path' }
  }
  const sudoPath = resolveTrustedExecutable('sudo')
  if (!sudoPath) {
    return { ok: false, reason: 'no-sudo' }
  }
  const candidates = packageType === 'deb' ? DEB_PACKAGE_MANAGERS : RPM_PACKAGE_MANAGERS
  for (const candidate of candidates) {
    const commands: string[] = []
    let resolvable = true
    for (const step of candidate) {
      const managerPath = resolveTrustedExecutable(step.name)
      if (!managerPath) {
        resolvable = false
        break
      }
      commands.push(['verify_orca;', sudoPath, managerPath, ...step.args, '"$pkg"'].join(' '))
    }
    if (resolvable) {
      // Keep the shell unprivileged so sudoers can authorize the package manager alone.
      const script = [
        `export PATH=${TRUSTED_EXECUTABLE_DIRECTORIES.join(':')}`,
        'download_again() { echo "Cannot verify the package. Reopen Orca and download the update again." >&2; exit 1; }',
        'staging_failed() { echo "Cannot prepare a private copy. Check that the package is readable and /var/tmp is writable with enough free space." >&2; exit 1; }',
        'dir=$(mktemp -d /var/tmp/orca.XXXXXXXXXX) || staging_failed',
        `pkg="$dir/orca.${packageType}"`,
        'trap \'chmod 700 "$dir"; rm -f "$pkg"; rmdir "$dir"\' EXIT',
        'trap "exit 1" HUP INT TERM',
        '[ -f "$1" ] && [ ! -L "$1" ] || download_again',
        // Bound the copy and include one extra byte to reject appended data.
        `head -c ${size + 1} < "$1" > "$pkg" || staging_failed`,
        'chmod 400 "$pkg" && chmod 500 "$dir" || staging_failed',
        `verify_orca() { [ -f "$pkg" ] && [ ! -L "$pkg" ] && echo "${expectedDigest.toString('hex')}  $pkg" | sha512sum -c - || download_again; }`,
        'verify_orca',
        'printf "Install the verified Orca package? [y/N] "',
        'read -r answer || exit 1',
        'case "$answer" in y|Y) ;; *) exit 1 ;; esac',
        ...commands
      ]
      if (candidate.some((step) => ['dnf', 'yum'].includes(step.name))) {
        script.push(
          'status=$?',
          'if [ "$status" -ne 0 ]; then echo "If your system requires signed local RPMs, ask your administrator for an approved signed package." >&2; fi',
          'exit "$status"'
        )
      }
      return {
        ok: true,
        command: `/bin/sh -c ${quote(script.join('; '))} orca ${quote(packagePath)}`
      }
    }
  }
  return { ok: false, reason: 'no-package-manager' }
}
