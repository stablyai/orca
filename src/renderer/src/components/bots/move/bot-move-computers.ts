// Where a bot can move. One of its two computers is always this one.
import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { CHAT_MOVE_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { classifyRuntimeEnvironmentHost } from '#shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { useMayMoveBots, useMovesBots } from './use-moves-bots'

/** `environmentId`: null is this computer. `installationId`: the paired one's, as it was listed here. */
export type BotMoveComputer = {
  environmentId: string | null
  installationId: string
  label: string
  offline: boolean
}

export function useBotMoveComputers(bot: BotOnHost): BotMoveComputer[] {
  const t = useTranslate()
  const target = botTarget(bot)
  const movesBots = useMovesBots()
  const mayMove = useMayMoveBots()
  const isOn = movesBots && mayMove
  const statuses = useRuntimeStatusByEnvironmentId()
  const environments = useAppStoreFields(
    EXECUTION_HOST_LABEL_FIELDS,
    useShallow((state) =>
      state.runtimeEnvironments.filter(
        (each) => classifyRuntimeEnvironmentHost(each).kind === 'network'
      )
    )
  )
  const labels = useAppStoreFields(
    EXECUTION_HOST_LABEL_FIELDS,
    useShallow((state) =>
      environments.map(({ id }) =>
        selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(id), { t })
      )
    )
  )
  return useMemo(() => {
    const others = environments.flatMap(({ id }, at): BotMoveComputer[] => {
      const entry = runtimeHostStatusEntry(statuses, id)
      const status = lastVerifiedRuntimeStatus(entry)
      const moves = status?.capabilities?.some((each) => each === CHAT_MOVE_RUNTIME_CAPABILITY)
      const installationId = status?.hostDescriptor?.installationId
      const offline = runtimeHostConnectionStateForEntry(entry) !== 'connected'
      return moves && installationId
        ? [{ environmentId: id, installationId, label: labels[at]!, offline }]
        : []
    })
    if (!isOn) {
      return []
    }
    if (target.kind === 'local') {
      return others
    }
    const own = others.find(({ environmentId }) => environmentId === target.environmentId)
    return own
      ? [
          {
            ...own,
            environmentId: null,
            label: t('bots.move.thisComputer', 'This computer')
          }
        ]
      : []
  }, [environments, isOn, labels, statuses, t, target])
}
