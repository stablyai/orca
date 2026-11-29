import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'

const DESKTOP_ENTRY_PREFIX = 'orca-profile-'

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

/**
 * Keeps one .desktop launcher per local Orca profile in sync under
 * ~/.local/share/applications (or $XDG_DATA_HOME), so each profile gets its
 * own dock/launcher icon that opens straight into it via `--orca-profile=<id>`
 * (see profile-launch-override.ts). Linux only; a single profile gets no
 * extra entries (nothing to pick between yet, and the installed package
 * already ships the plain Orca entry). Desktop integration is best-effort:
 * a failure here must never block startup or profile creation.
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
      for (const profile of profiles) {
        writeFileSync(
          desktopEntryPath(dir, profile.id),
          desktopEntryContents(profile, process.execPath),
          {
            mode: 0o644
          }
        )
      }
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
