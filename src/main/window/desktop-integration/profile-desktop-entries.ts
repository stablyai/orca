import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'

const DESKTOP_ENTRY_PREFIX = 'orca-profile-'
const BASE_DESKTOP_ENTRY_FILE_NAME = 'orca-ide.desktop'

function desktopEntryFileName(profileId: string): string {
  return `${DESKTOP_ENTRY_PREFIX}${encodeURIComponent(profileId)}.desktop`
}

/**
 * `process.execPath` inside a running AppImage is the ephemeral FUSE mount
 * path (e.g. `/tmp/.mount_orcaXXXXXX/orca-ide`), unique per launch and gone
 * once the process exits — unusable in a persisted `.desktop` Exec= line.
 * The AppImage runtime sets $APPIMAGE to the stable file path the user
 * actually launched; prefer that whenever it's present.
 */
function desktopEntryExecPath(): string {
  return process.env.APPIMAGE?.trim() || process.execPath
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
 * A raw, user-downloaded AppImage has no installer step to drop a `.desktop`
 * file (unlike deb/rpm, see after-install.sh) — it relies entirely on an
 * external integrator (AppImageLauncher, Gear Lever, ...) noticing the file.
 * electron-updater's self-update replaces that file's bytes in place, which
 * can make some integrators lose track of it (orca#22540: the launcher
 * entry vanishes after a self-update + reboot). Rewriting our own copy of
 * the base entry on every startup is self-healing regardless of whatever
 * external tool handled (or didn't handle) integration. Skipped for
 * deb/rpm installs, which already ship one.
 */
function syncBaseDesktopEntry(dir: string): void {
  if (!process.env.APPIMAGE?.trim()) {
    return
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, BASE_DESKTOP_ENTRY_FILE_NAME),
    baseDesktopEntryContents(desktopEntryExecPath()),
    {
      mode: 0o644
    }
  )
}

/**
 * Keeps one .desktop launcher per local Orca profile in sync under
 * ~/.local/share/applications (or $XDG_DATA_HOME), so each profile gets its
 * own dock/launcher icon that opens straight into it via `--orca-profile=<id>`
 * (see profile-launch-override.ts). Linux only; a single profile gets no
 * extra entries (nothing to pick between yet, and the installed package
 * already ships the plain Orca entry — except a raw AppImage, see
 * syncBaseDesktopEntry). Desktop integration is best-effort: a failure here
 * must never block startup or profile creation.
 */
export function syncProfileDesktopEntries(profiles: readonly OrcaProfileSummary[]): void {
  if (process.platform !== 'linux') {
    return
  }
  try {
    const dir = join(
      process.env.XDG_DATA_HOME?.trim() || join(homedir(), '.local', 'share'),
      'applications'
    )
    const keepFileNames =
      profiles.length > 1
        ? new Set(profiles.map((profile) => desktopEntryFileName(profile.id)))
        : new Set<string>()
    if (keepFileNames.size > 0) {
      mkdirSync(dir, { recursive: true })
      const execPath = desktopEntryExecPath()
      for (const profile of profiles) {
        writeFileSync(desktopEntryPath(dir, profile.id), desktopEntryContents(profile, execPath), {
          mode: 0o644
        })
      }
    } else {
      syncBaseDesktopEntry(dir)
    }
    pruneStaleDesktopEntries(dir, keepFileNames)
  } catch (error) {
    console.warn(
      '[profile-desktop-entries] failed to sync desktop entries:',
      error instanceof Error ? error.message : String(error)
    )
  }
}

function desktopEntryPath(dir: string, profileId: string): string {
  return join(dir, desktopEntryFileName(profileId))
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
