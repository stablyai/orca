// @protected-copy: a plugin language pack must not reword what the person is asked to allow.
import { translateMain } from '../../i18n/main-i18n'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { PluginActionConfirmationRequest } from './plugin-action-confirmation'
import type {
  PluginConfirmationAutomation,
  PluginConfirmationSubject
} from './plugin-confirmation-subject'

const NAME_MAX = 120
const PROMPT_EXCERPT_MAX = 400

/** Long text is cut, on one line, so the question stays readable. */
function excerpt(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${sliceAtCodeUnitLimit(line, max - 1)}…` : line
}

/** The line that says which automation this is: its short id, where and when it runs. */
function automationIdentity(automation: PluginConfirmationAutomation): string {
  const values = {
    id: automation.id.slice(0, 8),
    project:
      automation.project ??
      translateMain('plugins.actionConfirmation.unknownProject', 'an unknown project'),
    schedule: excerpt(automation.schedule, NAME_MAX)
  }
  return automation.workspace === null
    ? translateMain(
        'plugins.actionConfirmation.automationNewWorkspaces',
        'Automation {{id}}: a new workspace of {{project}} each run, on {{schedule}}.',
        values
      )
    : translateMain(
        'plugins.actionConfirmation.automationInWorkspace',
        'Automation {{id}}: in {{project}} / {{workspace}}, on {{schedule}}.',
        { ...values, workspace: excerpt(automation.workspace, NAME_MAX) }
      )
}

type AutomationField = Extract<
  PluginConfirmationSubject,
  { kind: 'automation.update' }
>['fields'][number]

function fieldLabel(field: AutomationField): string {
  switch (field) {
    case 'name':
      return translateMain('plugins.actionConfirmation.field.name', 'name')
    case 'prompt':
      return translateMain('plugins.actionConfirmation.field.prompt', 'prompt')
    case 'schedule':
      return translateMain('plugins.actionConfirmation.field.schedule', 'schedule')
    case 'timezone':
      return translateMain('plugins.actionConfirmation.field.timezone', 'timezone')
    case 'enabled':
      return translateMain('plugins.actionConfirmation.field.enabled', 'enabled')
  }
}

function fieldList(fields: readonly AutomationField[]): string {
  return fields
    .map(fieldLabel)
    .join(translateMain('plugins.actionConfirmation.fieldListSeparator', ', '))
}

/** The question Orca shows for a plugin's request. */
export function pluginConfirmationCopy(
  pluginName: string,
  subject: PluginConfirmationSubject
): PluginActionConfirmationRequest {
  if (subject.kind === 'google.calendar') {
    const action = translateMain(
      `plugins.actionConfirmation.googleCalendar.${subject.action}`,
      subject.action === 'create'
        ? 'create'
        : subject.action === 'update'
          ? 'update'
          : subject.action === 'delete'
            ? 'delete'
            : 'answer'
    )
    const lines = [
      translateMain('plugins.actionConfirmation.googleCalendar.account', 'Account: {{account}}', {
        account: excerpt(subject.accountEmail, NAME_MAX)
      }),
      translateMain(
        'plugins.actionConfirmation.googleCalendar.calendar',
        'Calendar: {{calendar}}',
        {
          calendar: excerpt(subject.calendarName || subject.calendarId, NAME_MAX)
        }
      ),
      ...(subject.eventSummary
        ? [
            translateMain('plugins.actionConfirmation.googleCalendar.event', 'Event: {{event}}', {
              event: excerpt(subject.eventSummary, NAME_MAX)
            })
          ]
        : []),
      ...(subject.start || subject.end
        ? [
            translateMain(
              'plugins.actionConfirmation.googleCalendar.when',
              'Time: {{start}} – {{end}}',
              {
                start: excerpt(subject.start ?? '', NAME_MAX),
                end: excerpt(subject.end ?? '', NAME_MAX)
              }
            )
          ]
        : []),
      ...(subject.response
        ? [
            translateMain(
              'plugins.actionConfirmation.googleCalendar.response',
              'Response: {{response}}',
              {
                response: subject.response
              }
            )
          ]
        : []),
      ...(subject.change
        ? [
            translateMain(
              'plugins.actionConfirmation.googleCalendar.change',
              'Change: {{change}}',
              { change: excerpt(subject.change, NAME_MAX) }
            )
          ]
        : [])
    ]
    return {
      message: translateMain(
        'plugins.actionConfirmation.googleCalendar.message',
        '{{plugin}} wants to {{action}} a Google Calendar event',
        { plugin: pluginName, action }
      ),
      detail: lines.join('\n'),
      confirmLabel: translateMain(
        'plugins.actionConfirmation.googleCalendar.confirm',
        subject.action === 'delete' ? 'Delete' : subject.action === 'update' ? 'Change' : 'Confirm'
      )
    }
  }
  const values = { plugin: pluginName, automation: excerpt(subject.automation.name, NAME_MAX) }
  const identity = automationIdentity(subject.automation)
  if (subject.kind === 'automation.delete') {
    return {
      message: translateMain(
        'plugins.actionConfirmation.deleteAutomation',
        '{{plugin}} wants to delete the automation “{{automation}}”',
        values
      ),
      detail: [
        identity,
        translateMain(
          'plugins.actionConfirmation.deleteAutomationDetail',
          'The plugin did not create it. Its schedule stops and it is removed from Automations.'
        )
      ].join('\n\n'),
      confirmLabel: translateMain('plugins.actionConfirmation.delete', 'Delete')
    }
  }
  return {
    message: translateMain(
      'plugins.actionConfirmation.changeAutomation',
      '{{plugin}} wants to change the automation “{{automation}}”',
      values
    ),
    detail: [
      identity,
      subject.elevated
        ? translateMain(
            'plugins.actionConfirmation.changeElevatedAutomationDetail',
            'It runs its agent with extra settings you chose (arguments, a permission mode or a precheck command). It would change: {{fields}}.',
            { fields: fieldList(subject.fields) }
          )
        : translateMain(
            'plugins.actionConfirmation.changeAutomationDetail',
            'The plugin did not create it. It would change: {{fields}}.',
            { fields: fieldList(subject.fields) }
          ),
      subject.prompt === undefined
        ? null
        : translateMain('plugins.actionConfirmation.newPrompt', 'New prompt: “{{prompt}}”', {
            prompt: excerpt(subject.prompt, PROMPT_EXCERPT_MAX)
          })
    ]
      .filter((line) => line !== null)
      .join('\n\n'),
    confirmLabel: translateMain('plugins.actionConfirmation.change', 'Change')
  }
}
