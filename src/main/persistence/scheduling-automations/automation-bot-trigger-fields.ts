import type {
  Automation,
  AutomationCreateInput
} from '../../../shared/automations/automation-definition'

/** The bot target, event triggers, wait, PR watch and explicit zone a new automation keeps, each only when set. */
export function botAndTriggerFields(
  input: Pick<AutomationCreateInput, 'bot' | 'on' | 'once' | 'prWatch' | 'timezoneExplicit'>
): Pick<Automation, 'bot' | 'on' | 'once' | 'prWatch' | 'timezoneExplicit'> {
  return {
    ...(input.bot ? { bot: input.bot } : {}),
    ...(input.on?.length ? { on: input.on } : {}),
    ...(input.once ? { once: input.once } : {}),
    ...(input.prWatch ? { prWatch: input.prWatch } : {}),
    ...(input.timezoneExplicit ? { timezoneExplicit: true } : {})
  }
}
