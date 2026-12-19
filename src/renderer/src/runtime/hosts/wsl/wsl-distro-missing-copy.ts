import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  findMissingWslDistroTerminalRefusal,
  type MissingWslDistroTerminalRefusal
} from '../../../../../shared/execution-host/project-runtime-terminal-refusal'
import {
  projectRuntimeRepairSentence,
  projectRuntimeRepairSourceSentence
} from '../../../../../shared/execution-host/project-runtime-repair-message'
import { stripClientEnvironmentFooter } from '../../../../../shared/feedback/client-environment-info'

/** The pane's own context: a project opened from a `\\wsl.localhost\<distro>` share names that distro. */
export type WslDistroMissingContext = { bridgeDistro?: string | null }

// Same wording as the project's runtime setting and agent launch, so every surface agrees.
function missingDistroMessage(
  { distro, source }: MissingWslDistroTerminalRefusal,
  context: WslDistroMissingContext,
  t: Translate
): string {
  const lines = [
    distro
      ? projectRuntimeRepairSentence(
          { reason: 'wsl-distro-missing', preferredRuntime: { kind: 'wsl', distro } },
          t
        )
      : t(
          'auto.components.settings.ProjectWindowsRuntimeSetting.distroMissingUnnamed',
          "This project's WSL distro is not installed. Choose an installed distro or switch this project to Windows."
        )
  ]
  if (source === 'global-default') {
    lines.push(projectRuntimeRepairSourceSentence(t))
  }
  // Only a share project's files live in the distro, so only it is advised to reinstall or remove.
  if (context.bridgeDistro && (!distro || context.bridgeDistro === distro)) {
    lines.push(
      t(
        'auto.components.terminal.pane.TerminalErrorToast.wslBridgeDistroMissing',
        "This project's files are in that distro. If you removed it, reinstall or import it, or remove the project from Quibo."
      )
    )
  }
  return lines.join('\n')
}

/** Replaces each line refusing a terminal for a missing distro, IPC wrapper and code included. */
export function localizeWslDistroMissingText(
  text: string,
  t: Translate = translate,
  context: WslDistroMissingContext = {}
): string {
  return text
    .split('\n')
    .map((line) => {
      const found = findMissingWslDistroTerminalRefusal(line)
      return found ? missingDistroMessage(found, context, t) : line
    })
    .join('\n')
}

/** A read of a distro share the registry no longer lists: the same words a share project's terminal gets. */
export function wslDistroNotInstalledReadMessage(distro: string, t: Translate = translate): string {
  return missingDistroMessage({ distro, source: null }, { bridgeDistro: distro }, t).replace(
    /\n/g,
    ' '
  )
}

/** Every line is this refusal: an uninstalled distro is a user state, not an Orca bug to report. */
export function isWslDistroMissingOnlyText(text: string): boolean {
  const lines = stripClientEnvironmentFooter(text)
    .split('\n')
    .filter((line) => line.trim().length > 0)
  return lines.length > 0 && lines.every((line) => findMissingWslDistroTerminalRefusal(line))
}
