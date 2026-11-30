import type { MobileAutomationRow, MobileAutomationRun } from './automation-reply-schema'
import type { AutomationRunScope } from './use-automation-runs'

export type AutomationView =
  | { kind: 'list' }
  | { kind: 'detail'; row: MobileAutomationRow }
  // Back returns to where it opened: the automation, or the Runs list.
  | { kind: 'run'; run: MobileAutomationRun; scope: AutomationRunScope; back: AutomationView }
