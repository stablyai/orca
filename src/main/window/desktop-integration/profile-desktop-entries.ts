import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'

const DESKTOP_ENTRY_PREFIX = 'orca-profile-'
const BASE_DESKTOP_ENTRY_FILE_NAME = 'orca-ide.desktop'

function desktopEntryFileName(profileId: string): string {
  return `${DESKTOP_ENTRY_PREFIX}${encodeURIComponent(profileId)}.desktop`
}

function desktopEntryContents(profile: OrcaProfileSummary, execPath: string): string {
  const escapedExec = execPath.replace(/"/g, '\\"')
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=Orca — ${profile.name}`,
    'GenericName=IDE',
    `Exec="${escapedExec}" --orca-profile=${profile.id}`,
    // Matches electron-builder's Linux executableName so the installed icon resolves by name.
    'Icon=orca-ide',
    'Terminal=false',
    // Matches the main app's window class so docks group these launches with it, not as a stray window.
    'StartupWMClass=orca',
    'Categories=Development;IDE;',
    `X-Orca-Profile-Id=${profile.id}`,
    ''
  ].join('\n')
}

function baseDesktopEntryContents(execPath: string): string {
  const escapedExec = execPath.replace(/"/g, '\\"')
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Orca',
    'GenericName=IDE',
    `Exec="${escapedExec}"`,
    'Icon=orca-ide',
    'Terminal=false',
    'StartupWMClass=orca',
    'Categories=Development;IDE;',
    ''
  ].join('\n')
}

/**
 * Every launcher this run wants on disk, by file name.
 *
 * Exec= must name a path that still exists on the next boot. Inside a running AppImage
 * `process.execPath` is the ephemeral FUSE mount (e.g. `/tmp/.mount_orcaXXXXXX/orca-ide`), unique per
 * launch and gone once the process exits; the AppImage runtime sets $APPIMAGE to the stable file the
 * user actually launched, so prefer that.
 *
 * A raw AppImage also has no installer step to drop a base `.desktop` file (deb/rpm get one from
 * after-install.sh) and depends on an external integrator (AppImageLauncher, Gear Lever, ...)
 * noticing the file. electron-updater's self-update replaces that file's bytes in place, which can
 * make such an integrator lose track of it (orca#22540: the launcher vanishes after a self-update and
 * reboot). Rewriting our own base entry on every startup self-heals that whatever integrator is in
 * play; other installs already ship the base entry, so they get none here.
 *
 * Per-profile entries exist only with more than one profile (nothing to pick between otherwise).
 */
function plannedDesktopEntries(profiles: readonly OrcaProfileSummary[]): Map<string, string> {
  const appImagePath = process.env.APPIMAGE?.trim()
  const execPath = appImagePath || process.execPath
  const planned = new Map<string, string>()
  if (appImagePath) {
    planned.set(BASE_DESKTOP_ENTRY_FILE_NAME, baseDesktopEntryContents(execPath))
  }
  if (profiles.length > 1) {
    for (const profile of profiles) {
      planned.set(desktopEntryFileName(profile.id), desktopEntryContents(profile, execPath))
    }
  }
  return planned
}

/**
 * Keeps the .desktop launchers in sync under ~/.local/share/applications (or $XDG_DATA_HOME): one per
 * local Orca profile, so each gets its own dock/launcher icon that opens straight into it via
 * `--orca-profile=<id>` (see profile-launch-override.ts), plus a self-healing base entry for a raw
 * AppImage (see plannedDesktopEntries). Linux only. Desktop integration is best-effort: a failure
 * here must never block startup or profile creation.
 */
export function syncProfileDesktopEntries(profiles: readonly OrcaProfileSummary[]): void {
  // `electron <app path>` launches (pnpm dev) run the bare electron binary, which cannot start Orca without
  // that app path, so an entry pointing at it would be broken and only litter a developer's real launcher.
  if (process.platform !== 'linux' || process.defaultApp) {
    return
  }
  try {
    const dir = join(
      process.env.XDG_DATA_HOME?.trim() || join(homedir(), '.local', 'share'),
      'applications'
    )
    const planned = plannedDesktopEntries(profiles)
    if (planned.size > 0) {
      mkdirSync(dir, { recursive: true })
      for (const [fileName, contents] of planned) {
        writeFileSync(join(dir, fileName), contents, { mode: 0o644 })
      }
    }
    pruneStaleDesktopEntries(dir, new Set(planned.keys()))
  } catch (error) {
    console.warn(
      '[profile-desktop-entries] failed to sync desktop entries:',
      error instanceof Error ? error.message : String(error)
    )
  }
}

/** Drops entries this run no longer wants: a profile deleted, or the count dropped back to one. */
function pruneStaleDesktopEntries(dir: string, keepFileNames: ReadonlySet<string>): void {
  let existing: string[]
  try {
    existing = readdirSync(dir)
  } catch {
    // Directory never existed (e.g. still on one profile): nothing to prune.
    return
  }
  for (const fileName of existing) {
    if (fileName.startsWith(DESKTOP_ENTRY_PREFIX) && !keepFileNames.has(fileName)) {
      try {
        unlinkSync(join(dir, fileName))
      } catch (error) {
        console.warn(
          `[profile-desktop-entries] failed to remove stale entry ${fileName}:`,
          error instanceof Error ? error.message : String(error)
        )
      }
    }
  }
}
