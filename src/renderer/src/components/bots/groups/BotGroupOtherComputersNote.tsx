import { useTranslate } from '@/i18n/use-translate'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { resolveDesktopWindowStatus } from '#shared/remote-runtime/session-graph/cli-app-status-projection'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'

function hasOpenWindow(entry: RuntimeEnvironmentStatus | undefined): boolean {
  const status = entry?.status
  return (
    !!status &&
    runtimeHostConnectionStateForEntry(entry) === 'connected' &&
    resolveDesktopWindowStatus(status) === 'available'
  )
}

/** Other computers' bots join or leave a room only in its own Orca window, so that computer is named only
 *  while it says it has one open. */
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
  const environmentId = parsed?.kind === 'runtime' ? parsed.environmentId : null
  const host = useBotComputerLabel(hostId)
  const openWindow = useRuntimeHostStatusSelector(environmentId, hasOpenWindow)
  // An unnamed computer's label is its id.
  const named = host && host !== environmentId && host !== hostId
  return (
    <p id={id} className="mt-2 text-xs [overflow-wrap:anywhere] text-muted-foreground">
      {named && openWindow
        ? t(
            'bots.groups.changeOnGroupComputer',
            "To add or remove bots that aren't on {{host}}, open this group in Orca there.",
            { host }
          )
        : t(
            'bots.groups.notChangeableHere',
            "Bots that aren't on the group's computer can't be changed from here."
          )}
    </p>
  )
}
