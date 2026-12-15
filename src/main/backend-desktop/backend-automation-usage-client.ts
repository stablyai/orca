import type { AutomationUsageClient } from '../../shared/backend/backend-service-contract'
export function createBackendAutomationUsageClient(
  provider: 'claudeUsage' | 'codexUsage',
  call: (method: string, input: unknown) => Promise<unknown>
): AutomationUsageClient {
  return {
    getAutomationRunUsage: async (input) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The private usage service returns its typed automation result for this provider method.
      (await call(`${provider}:getAutomationRunUsage`, input)) as Awaited<
        ReturnType<AutomationUsageClient['getAutomationRunUsage']>
      >
  }
}
