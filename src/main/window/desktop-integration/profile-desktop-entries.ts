import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'

const BASE_DESKTOP_ENTRY_FILE_NAME = 'orca-ide.desktop'

/**
 * Several data dirs can share one launcher directory (a work store and a personal store, a dev profile),
 * and every store names its first profile `local-default`. Entries are therefore keyed by the data dir
 * they belong to, so two stores neither overwrite each other's files nor prune them.
 */
function storeEntryPrefix(userDataPath: string): string {
  return `orca-profile-${createHash('sha1').update(userDataPath).digest('hex').slice(0, 8)}-`
}

/**
 * A Desktop Entry string value (the spec's string/localestring type). A reader splits a file on newlines,
 * so an unescaped newline in a profile name would write new keys (`Hidden=true` hides the launcher).
 * Backslash, newline, CR and tab are escaped; leading and trailing spaces, which a reader strips, become `\s`.
 */
function desktopEntryString(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/^ +/, (spaces) => '\\s'.repeat(spaces.length))
    .replace(/ +$/, (spaces) => '\\s'.repeat(spaces.length))
}

/**
 * The Exec= value for an argv. Each argument is double-quoted, since it may hold spaces; inside double quotes
 * a reader still expands `"`, `` ` ``, `$` and `\`, so those are backslash-escaped, and `%` starts a field
 * code, so it is doubled. The whole value is then escaped as a Desktop Entry string, which doubles those
 * backslashes again.
 */
function execValue(args: readonly string[]): string {
  const quoted = args.map((arg) => `"${arg.replace(/["`$\\]/g, '\\$&').replace(/%/g, '%%')}"`)
  return desktopEntryString(quoted.join(' '))
}

function desktopEntryContents(
  profile: OrcaProfileSummary,
  launcher: string,
  userDataPath: string
): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${desktopEntryString(`Orca — ${profile.name}`)}`,
    'GenericName=IDE',
    // The data dir is spelled out so the launcher opens the store this profile lives in, not whichever
    // one the bare command defaults to (a wrapper may have pointed this run elsewhere).
    `Exec=${execValue([launcher, `--user-data-dir=${userDataPath}`, `--orca-profile=${profile.id}`])}`,
    // Matches electron-builder's Linux executableName so the installed icon resolves by name.
    'Icon=orca-ide',
    'Terminal=false',
    // Matches the main app's window class so docks group these launches with it, not as a stray window.
    'StartupWMClass=orca',
    'Categories=Development;IDE;',
    `X-Orca-Profile-Id=${desktopEntryString(profile.id)}`,
    ''
  ].join('\n')
}

function baseDesktopEntryContents(launcher: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Orca',
    'GenericName=IDE',
    `Exec=${execValue([launcher])}`,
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
 * Exec= must name something that still starts Orca on the next boot, and `process.execPath` often does
 * not:
 * - Inside a running AppImage it is the ephemeral FUSE mount (`/tmp/.mount_orcaXXXXXX/orca-ide`), unique
 *   per launch and gone once the process exits. The AppImage runtime sets $APPIMAGE to the stable file
 *   the user actually launched, so prefer that.
 * - Behind a wrapper (a Nix FHS environment, a Flatpak, a personal script that fixes the data dir) it is
 *   the bare binary, which cannot start Orca without the wrapper. Such a package sets
 *   $ORCA_DESKTOP_ENTRY_EXEC to the command that does, and that wins over everything else.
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
function plannedDesktopEntries(
  profiles: readonly OrcaProfileSummary[],
  userDataPath: string,
  entryPrefix: string
): Map<string, string> {
  const appImagePath = process.env.APPIMAGE?.trim()
  const launcher = process.env.ORCA_DESKTOP_ENTRY_EXEC?.trim() || appImagePath || process.execPath
  const planned = new Map<string, string>()
  if (appImagePath) {
    planned.set(BASE_DESKTOP_ENTRY_FILE_NAME, baseDesktopEntryContents(appImagePath))
  }
  if (profiles.length > 1) {
    for (const profile of profiles) {
      planned.set(
        `${entryPrefix}${encodeURIComponent(profile.id)}.desktop`,
        desktopEntryContents(profile, launcher, userDataPath)
      )
    }
  }
  return planned
}

/**
 * Keeps the .desktop launchers in sync under ~/.local/share/applications (or $XDG_DATA_HOME): one per
 * local Orca profile, so each gets its own dock/launcher icon that opens straight into it via
 * `--orca-profile=<id>` (see profile-launch-override.ts), plus a self-healing base entry for a raw
 * AppImage (see plannedDesktopEntries). Linux only, and only for a desktop run: a headless `serve` has no
 * launcher to offer and its caller does not ask. Desktop integration is best-effort: a failure here
 * must never block startup or profile creation.
 */
export function syncProfileDesktopEntries(
  profiles: readonly OrcaProfileSummary[],
  userDataPath: string
): void {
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
    const entryPrefix = storeEntryPrefix(userDataPath)
    const planned = plannedDesktopEntries(profiles, userDataPath, entryPrefix)
    if (planned.size > 0) {
      mkdirSync(dir, { recursive: true })
      for (const [fileName, contents] of planned) {
        writeFileSync(join(dir, fileName), contents, { mode: 0o644 })
      }
    }
    pruneStaleDesktopEntries(dir, entryPrefix, new Set(planned.keys()))
  } catch (error) {
    console.warn(
      '[profile-desktop-entries] failed to sync desktop entries:',
      error instanceof Error ? error.message : String(error)
    )
  }
}

/** Drops this store's entries that this run no longer wants: a profile deleted, or the count back at one. */
function pruneStaleDesktopEntries(
  dir: string,
  entryPrefix: string,
  keepFileNames: ReadonlySet<string>
): void {
  let existing: string[]
  try {
    existing = readdirSync(dir)
  } catch {
    // Directory never existed (e.g. still on one profile): nothing to prune.
    return
  }
  for (const fileName of existing) {
    if (fileName.startsWith(entryPrefix) && !keepFileNames.has(fileName)) {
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
