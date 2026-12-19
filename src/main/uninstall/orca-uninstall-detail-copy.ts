import { translateMain } from '../i18n/main-i18n'

export const hooksStillPresentDetail = (): string =>
  translateMain(
    'settings.uninstall.detail.hooksStillPresent',
    'Quibo hooks are still in this file.'
  )

export const otherBuildUsesHooksDetail = (otherBuild: string): string =>
  translateMain(
    'settings.uninstall.detail.otherBuildUsesHooks',
    '{{otherBuild}} still uses these hooks.',
    { otherBuild }
  )

export const disableHooksFailedDetail = (detail: string): string =>
  translateMain(
    'settings.uninstall.detail.disableHooksFailed',
    'Could not turn off agent status hooks: {{detail}}',
    { detail }
  )

export const commandStillRegisteredDetail = (): string =>
  translateMain(
    'settings.uninstall.detail.commandStillRegistered',
    'The command is still registered.'
  )

export const otherBuildUsesScriptsDetail = (otherBuild: string): string =>
  translateMain(
    'settings.uninstall.detail.otherBuildUsesScripts',
    '{{otherBuild}} still uses them.',
    { otherBuild }
  )

export const stillUsedByAgentsDetail = (names: string): string =>
  translateMain('settings.uninstall.detail.stillUsedByAgents', 'Still used by {{names}}.', {
    names
  })

export const hostNotConnectedDetail = (): string =>
  translateMain('settings.uninstall.host.notConnected', 'Not connected.')
