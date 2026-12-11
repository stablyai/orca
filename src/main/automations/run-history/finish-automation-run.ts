import type { AutomationServiceOptions } from '../automation-service-options'
import { writeAutomationRunUsage } from './run-usage-collection'

export async function finishAutomationRun(
  input: Parameters<typeof writeAutomationRunUsage>[0] &
    Pick<AutomationServiceOptions, 'closeSuccessfulRunTab'>
) {
  const { run, closeSuccessfulRunTab } = input
  if (run.usage) {
    return run
  }
  if (run.closeTabOnSuccess && run.status === 'completed' && !run.error) {
    await closeSuccessfulRunTab?.(run).catch((error: unknown) => {
      console.warn('[automations] could not close a successful run tab:', error)
    })
  }
  return writeAutomationRunUsage(input)
}
