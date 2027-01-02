// Which computer a Delete question is about.
import type React from 'react'
import { Laptop } from 'lucide-react'
import { HostNameBadge } from '@/components/settings/host-scope/SettingsHostBadge'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { selectBotComputerLabel, useBotComputerLabel } from '../hosts/use-bot-host-label'

/** The line under the title, read with the description; undefined on this computer, or when the bots are on several. */
export function botDeleteComputerLine(
  bots: readonly Bot[],
  className: string
): React.JSX.Element | undefined {
  const [hostId, ...others] = new Set(bots.map((bot) => bot.hostId))
  const name =
    hostId && others.length === 0 ? selectBotComputerLabel(useAppStore.getState(), hostId) : null
  return name ? (
    <span className={cn('flex pt-1', className)}>
      <HostNameBadge name={name} whole />
    </span>
  ) : undefined
}

/** One computer with the names of its bots, as two cells of a grid. */
export function BotDeleteComputerRow({
  hostId,
  names
}: {
  hostId: ExecutionHostId
  names: string
}): React.JSX.Element {
  const t = useTranslate()
  const elsewhere = useBotComputerLabel(hostId)
  const own = useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) =>
    selectExecutionHostDisplayLabel(state, hostId, { t })
  )
  const name = elsewhere ?? own
  return (
    <>
      <span className="flex min-w-0 items-start py-[calc((1lh-1rem)/2)]">
        <HostNameBadge name={name} icon={elsewhere ? undefined : Laptop} whole />
      </span>
      <span className="min-w-0">{names}</span>
    </>
  )
}
