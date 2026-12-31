import { useTranslate } from '@/i18n/use-translate'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import { resolveDesktopWindowStatus } from '#shared/remote-runtime/session-graph/cli-app-status-projection'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'

function hasNoWindow(entry: RuntimeEnvironmentStatus | undefined): boolean {
  const status = lastVerifiedRuntimeStatus(entry)
  return status !== null && resolveDesktopWindowStatus(status) === 'blocked'
}

/** Why other computers' bots can't change here. Only a room's own Orca window adds them, so a server
 *  without one keeps to its own bots. */
export function BotGroupOtherComputersNote({
  id,
  group
}: {
  id: string
  group: BotGroup | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const hostId = group?.hostId ?? LOCAL_EXECUTION_HOST_ID
  const parsed = parseRoutableExecutionHostId(hostId)
  const host = useBotComputerLabel(hostId)
  const noWindow = useRuntimeHostStatusSelector(
    parsed?.kind === 'runtime' ? parsed.environmentId : null,
    hasNoWindow
  )
  return (
    <p id={id} className="mt-2 text-xs text-muted-foreground">
      {host && !noWindow
        ? t(
            'bots.groups.addOnGroupComputer',
            'To add bots from other computers, open this group in Orca on {{host}}.',
            { host }
          )
        : t('bots.groups.sameComputer', 'Bots in a group must be on the same computer.')}
    </p>
  )
}
