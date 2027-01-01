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
import { useMovesBots } from './use-moves-bots'

/** `environmentId`: null is this computer. */
export type BotMoveComputer = { environmentId: string | null; label: string; offline: boolean }

export function useBotMoveComputers(bot: BotOnHost): BotMoveComputer[] {
  const t = useTranslate()
  const target = botTarget(bot)
  const movesHere = useMovesBots()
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
      const moves = lastVerifiedRuntimeStatus(entry)?.capabilities?.some(
        (each) => each === CHAT_MOVE_RUNTIME_CAPABILITY
      )
      const offline = runtimeHostConnectionStateForEntry(entry) !== 'connected'
      return moves ? [{ environmentId: id, label: labels[at]!, offline }] : []
    })
    if (!movesHere) {
      return []
    }
    if (target.kind === 'local') {
      return others
    }
    const own = others.find(({ environmentId }) => environmentId === target.environmentId)
    return own
      ? [
          {
            environmentId: null,
            label: t('bots.move.thisComputer', 'This computer'),
            offline: own.offline
          }
        ]
      : []
  }, [environments, labels, movesHere, statuses, t, target])
}
