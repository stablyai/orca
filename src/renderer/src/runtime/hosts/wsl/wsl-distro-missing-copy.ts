import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { findMissingWslDistroTerminalRefusal } from '../../../../../shared/execution-host/project-runtime-terminal-refusal'

function missingDistroMessage(distro: string | null, t: Translate): string {
  return distro
    ? t(
        'wslDistroHold.terminalDistroMissing',
        'The WSL distro "{{distro}}" is no longer installed, so Orca can\'t open a terminal for this project. Reinstall or import the distro, or remove the project from Orca.',
        { distro }
      )
    : t(
        'wslDistroHold.terminalDistroMissingUnnamed',
        "This project's WSL distro is no longer installed, so Orca can't open a terminal for it. Reinstall or import the distro, or remove the project from Orca."
      )
}

/** Replaces each line refusing a terminal for a missing distro, IPC wrapper and code included. */
export function localizeWslDistroMissingText(text: string, t: Translate = translate): string {
  return text
    .split('\n')
    .map((line) => {
      const found = findMissingWslDistroTerminalRefusal(line)
      return found ? missingDistroMessage(found.distro, t) : line
    })
    .join('\n')
}

/** An uninstalled distro is a user state with real next steps, not an Orca bug to report. */
export function isWslDistroMissingText(text: string): boolean {
  return findMissingWslDistroTerminalRefusal(text) !== null
}
