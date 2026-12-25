import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { buildMobileQuickCommandLaunch, type MobileQuickCommandLaunch } from './quick-commands'

import { triggerError } from '../../platform/haptics/haptics'
import { translate } from '../../i18n/mobile-i18n'
import type { TerminalQuickCommand } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import type { MobileNewTabAgentOption } from '../../session/agent-launch/mobile-new-tab-agent-options'

export type MobileSessionQuickCommandLaunchScope = Pick<
  MobileSessionGroups,
  'connection' | 'creation' | 'feedback'
>

type launchMobileSessionQuickCommandController = Pick<
  MobileSessionGroups,
  'connection' | 'creation' | 'feedback'
>

export function launchMobileSessionQuickCommand(
  scope: launchMobileSessionQuickCommandController,
  createTerminal: (
    agent?: MobileNewTabAgentOption['agent'],
    options?: MobileQuickCommandLaunch['options'] & { errorToast?: string }
  ) => Promise<unknown>,
  command: TerminalQuickCommand,
  hostPlatform: NodeJS.Platform | undefined
): boolean {
  if (
    !scope.connection.client ||
    scope.connection.connState !== 'connected' ||
    scope.creation.creatingTerminalRef.current ||
    scope.creation.creatingBrowser ||
    scope.creation.creatingMarkdown
  ) {
    return false
  }
  const launch = buildMobileQuickCommandLaunch(
    command,
    hostPlatform,
    scope.connection.hostCapabilities
  )
  if (!launch) {
    triggerError()
    scope.feedback.showToast(
      translate(
        'session.quickCommandLaunch.editBeforeRunning',
        'Edit this quick command before running it'
      ),
      1800
    )
    return false
  }
  const label =
    command.label.trim() || translate('session.quickCommandLaunch.defaultLabel', 'Quick command')
  void createTerminal(launch.agent, {
    ...launch.options,
    errorToast: translate('session.quickCommandLaunch.runFailed', "Couldn't run {{label}}", {
      label
    })
  })
  return true
}
