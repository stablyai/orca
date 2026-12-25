import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

/** Asks `orca-terminal-host` to become the process macOS holds responsible for its terminals. */
export const OWN_TERMINAL_IDENTITY_ARG = '--own-terminal-identity'
const CHOICE_ON = 'on'

// A file, not the daemon's environment: daemons outlive the app, and a host they start later must follow the setting.
const choicePath = (runtimeDir: string): string =>
  join(runtimeDir, 'mac-terminal-host-own-identity')

/** The one place that decides the default; an unset setting is not a choice. */
export function macTerminalHostOwnIdentityEnabled(
  settings: Pick<GlobalSettings, 'experimentalMacTerminalHostIdentity'> | null | undefined
): boolean {
  return settings?.experimentalMacTerminalHostIdentity === true
}

export async function saveMacTerminalHostIdentityChoice(
  runtimeDir: string,
  enabled: boolean
): Promise<void> {
  if (!enabled) {
    await rm(choicePath(runtimeDir), { force: true })
    return
  }
  await mkdir(runtimeDir, { recursive: true, mode: 0o700 })
  await writeFile(choicePath(runtimeDir), CHOICE_ON, { mode: 0o600 })
}

/** Extra arguments for a new detached host. Anything but a readable "on" keeps macOS's default. */
export async function macTerminalHostIdentityArgs(runtimeDir: string): Promise<string[]> {
  if (process.platform !== 'darwin') {
    return []
  }
  const choice = await readFile(choicePath(runtimeDir), 'utf8').catch(() => '')
  return choice === CHOICE_ON ? [OWN_TERMINAL_IDENTITY_ARG] : []
}
