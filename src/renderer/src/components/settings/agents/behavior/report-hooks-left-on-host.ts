import { toast } from 'sonner'
import { getIntlLocaleForCopy } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { wslHostDistroForTarget } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import { hasAgentHooksOnDisk } from '../../../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { AgentHookInstallStatus } from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { parseRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

type HookReport = { enabled: boolean; statuses: AgentHookInstallStatus[] }

/** That computer removes hooks before it answers "off", so any still there could not be removed. */
export async function reportHooksLeftOnHost(
  environmentId: string,
  isLatest: () => boolean,
  t: Translate
): Promise<void> {
  const target = { kind: 'environment', environmentId } as const
  const environments = useAppStore.getState().runtimeEnvironments
  // A WSL host keeps its hooks on purpose: the Windows app's panes in that distro share them.
  if (
    parseRelayedWslHostEnvironmentId(environmentId) ||
    wslHostDistroForTarget(target, environments)
  ) {
    return
  }
  // An older Orca cannot answer; one still enabled never saved "off", or was turned on again.
  const report = await callRuntimeRpc<HookReport>(target, 'agentHooks.status', null).catch(
    () => null
  )
  const left = report?.statuses.filter((it) => it.state === 'error' || hasAgentHooksOnDisk(it))
  if (!left?.length || report?.enabled || !isLatest()) {
    return
  }
  const names = new Intl.ListFormat(getIntlLocaleForCopy('agentHooks.removeFailedTitle'))
  const vars = { agent: names.format(left.map((it) => getAgentLabel(it.agent))), n: left.length }
  const title =
    vars.n > 2
      ? t('agentHooks.removeFailedTitleCount', 'Couldn’t remove CLI hooks for {{n}} agents', vars)
      : t('agentHooks.removeFailedTitle', 'Couldn’t remove CLI hooks for {{agent}}', vars)
  toast.error(title, { id: `host-setting:${environmentId}` })
}
