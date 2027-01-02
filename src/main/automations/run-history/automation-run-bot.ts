import type {
  AutomationRun,
  ReadonlyAutomationRun
} from '#shared/automations/history/automation-run'

/** Host-only history. Explicit null means non-bot. Older records lack the stamp. */
export type StoredAutomationRun = ReadonlyAutomationRun & { botIdAtAdmission?: string | null }

/** Retargeting can give the new audience access to runs by a different bot. */
export function withoutLocalBotId({
  botIdAtAdmission: _local,
  ...run
}: StoredAutomationRun): AutomationRun {
  return run
}
