import type { AutomationBotTarget } from '../../shared/automations/automation-definition'
import { RuntimeClientError } from '../runtime/connection/types'

/** --let-bot-react on|off, as the editor's "Let <bot> react" switch; undefined when not given. */
export function parseLetBotReact(raw: string | undefined): boolean | undefined {
  if (raw !== undefined && raw !== 'on' && raw !== 'off') {
    throw new RuntimeClientError('invalid_argument', '--let-bot-react must be on or off')
  }
  return raw === undefined ? undefined : raw === 'on'
}

// Only a run in its own conversation that reports to the Chat leaves a note the bot could react to.
export function refuseIdleReact(target: AutomationBotTarget): AutomationBotTarget {
  if (target.letBotReact && (target.runsIn !== 'new' || target.resultsTo !== 'chat')) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--let-bot-react on needs --runs-in new and --results-to chat'
    )
  }
  return target
}
