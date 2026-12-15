// Checks every listed host's bots so two Orca computers never share one Feishu/Lark App ID.
import { readBots } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { botLarkApps, type Bot } from '../../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { selectBotComputerLabel } from '../use-bot-host-label'
import { LARK_SETUP_ERR, type LarkAppAlreadyLinkedError } from './lark-setup-step'

function remoteComputerName(hostId: ExecutionHostId, label: string | null): string | null {
  const trimmed = label?.trim() ?? ''
  if (!trimmed || trimmed === 'Unknown host') {
    return null
  }
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'runtime' && trimmed === parsed.environmentId) {
    return null
  }
  return trimmed
}

/** Build the duplicate-app setup error for the host that already holds the App ID. */
export function larkAppAlreadyLinkedErrorForHost(
  holderHostId: ExecutionHostId,
  state: AppState = useAppStore.getState()
): LarkAppAlreadyLinkedError {
  const label = selectBotComputerLabel(state, holderHostId)
  if (holderHostId === LOCAL_EXECUTION_HOST_ID) {
    const trimmed = label?.trim() ?? ''
    return {
      code: LARK_SETUP_ERR.appAlreadyLinked,
      where: trimmed ? { host: trimmed } : 'local'
    }
  }
  const host = remoteComputerName(holderHostId, label)
  return {
    code: LARK_SETUP_ERR.appAlreadyLinked,
    where: host ? { host } : 'unknown'
  }
}

/**
 * Find another bot on this computer or any paired server that already uses `appId`.
 * Reconnecting the same bot on the same computer is allowed.
 */
export function findDuplicateLarkAppError(
  target: Pick<Bot, 'id' | 'hostId'>,
  appId: string,
  bots: readonly Bot[] = readBots(),
  state: AppState = useAppStore.getState()
): LarkAppAlreadyLinkedError | null {
  const normalized = appId.trim()
  if (!normalized) {
    return null
  }
  const holder = bots.find(
    (entry) =>
      !(entry.id === target.id && entry.hostId === target.hostId) &&
      botLarkApps(entry).some((app) => app.appId === normalized)
  )
  return holder ? larkAppAlreadyLinkedErrorForHost(holder.hostId, state) : null
}
