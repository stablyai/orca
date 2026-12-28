import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RpcResultByMethod } from '../../../../../shared/rpc-contract/rpc-result-by-method'
import type { AutomationListResult } from '../../../../../shared/automations/ownership/automation-list-scope'

/** Automations that would otherwise still run and that removing these hosts orphans; one-off waits stay unlisted, as on the Automations page. */
export function countAutomationsOnSshHosts(
  { automations, items }: Pick<AutomationListResult, 'automations' | 'items'>,
  targetIds: readonly string[]
): number {
  const targets = new Set(targetIds)
  const pinned = new Set(
    items.flatMap(({ automationId, selector }) =>
      selector.kind === 'ssh' && targets.has(selector.targetId) ? [automationId] : []
    )
  )
  return automations.filter(({ id, enabled, once }) => enabled && !once && pinned.has(id)).length
}

/** Only this computer's automations use its SSH hosts; a paired server's use its own registry. */
export async function readAutomationCountOnSshHosts(targetIds: readonly string[]): Promise<number> {
  const listed = await callRuntimeRpc<
    Extract<RpcResultByMethod['automation.list'], AutomationListResult>
  >({ kind: 'local' }, 'automation.list', undefined, { timeoutMs: 15_000 })
  return countAutomationsOnSshHosts(listed, targetIds)
}
