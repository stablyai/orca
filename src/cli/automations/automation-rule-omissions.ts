import type { Automation } from '../../shared/automations/automation-definition'

export type RuleWarnings = {
  /** Connector notes added to the listing by the CLI. */
  wontFire?: Record<string, string>
  /** By automation ID. Older hosts omit this. */
  omittedTriggerIds?: Record<string, string[]>
}

export function ruleWarnings(result: RuleWarnings, automation: Automation): string[] {
  const note = result.wontFire?.[automation.id]
  const warnings = note ? [note] : []
  const ids = result.omittedTriggerIds?.[automation.id]
  if (ids?.length) {
    const dropped = new Set(ids)
    const rules = (automation.on ?? []).flatMap((rule, index) =>
      dropped.has(rule.id) ? [`#${index + 1} ${rule.source}.${rule.event}`] : []
    )
    if (rules.length) {
      warnings.push(
        `Warning: this host cannot register ${rules.join(', ')} within the Quibo Cloud limit. Pause or remove unused event rules, then check again.`
      )
    }
  }
  return warnings
}
