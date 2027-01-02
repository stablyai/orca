import type { RuntimeJiraCommands } from '../integrations/jira/runtime-jira-commands'
import type { RuntimeEmulatorCommands } from '../emulator/runtime-emulator-commands'

type AsyncMethodName<T> = {
  [K in keyof T]: T[K] extends (...args: never[]) => Promise<unknown> ? K : never
}[keyof T]

export const JIRA_ASYNC_COMMAND_NAMES = [
  'jiraGenerateIssueSummary',
  'jiraConnect',
  'jiraDisconnect',
  'jiraSelectSite',
  'jiraStatus',
  'jiraReadStatus',
  'jiraTestConnection',
  'jiraSearchIssues',
  'jiraListIssues',
  'jiraCreateIssue',
  'jiraGetIssue',
  'jiraLookupIssueSummary',
  'jiraUpdateIssue',
  'jiraAddIssueComment',
  'jiraIssueComments',
  'jiraListProjects',
  'jiraListFavouriteFilters',
  'jiraListIssueTypes',
  'jiraListCreateFields',
  'jiraListPriorities',
  'jiraListAssignableUsers',
  'jiraSearchUsers',
  'jiraListTransitions',
  'jiraGetProjectStatusOrder'
] as const satisfies readonly AsyncMethodName<RuntimeJiraCommands>[]

export const EMULATOR_COMMAND_NAMES = [
  'emulatorTap',
  'emulatorGesture',
  'emulatorType',
  'emulatorKey',
  'emulatorButton',
  'emulatorRotate',
  'emulatorSyncKeyboardLayout',
  'emulatorCheckInput',
  'emulatorRepairInput',
  'emulatorKeyboard',
  'emulatorExec',
  'emulatorAttach',
  'emulatorList',
  'emulatorUnregisterActive',
  'emulatorListSimulators',
  'emulatorAvailability',
  'emulatorListDevices',
  'emulatorAddFile',
  'emulatorInstall',
  'emulatorLaunch',
  'emulatorPermissions',
  'emulatorAx',
  'emulatorLogcat',
  'emulatorOpenUrl',
  'emulatorScreenshot',
  'emulatorReadCapture',
  'emulatorKill',
  'emulatorShutdown',
  'emulatorListTabs',
  'emulatorCloseTab',
  'emulatorExecRaw'
] as const satisfies readonly AsyncMethodName<RuntimeEmulatorCommands>[]

/** The result has exactly the named methods, so a surface that needs one left out fails to typecheck. */
export function bindLazyAsyncMethods<T extends object, Name extends AsyncMethodName<T>>(
  load: () => Promise<T>,
  names: readonly Name[]
): Pick<T, Name> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fromEntries loses the key type of the names it was built from.
  return Object.fromEntries(
    names.map((name) => [
      name,
      async (...args: unknown[]) => {
        const instance = await load()
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every name in names is checked against T, whose members are all methods.
        return (instance[name] as (...callArgs: unknown[]) => unknown)(...args)
      }
    ])
  ) as Pick<T, Name>
}
