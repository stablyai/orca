import { useCallback, useState, type ReactNode } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import type { HostScreenController } from '../host-screen/use-host-screen-controller'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { Worktree, WorktreeRowView } from '../worktree/workspace-list/workspace-list-types'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { botPinMenuAction } from './bot-group-menu-actions'
import { botFailureMessage } from './bot-failure-message'
import { botUpdate } from './bot-sheet-operations'
import type { MobileBotRowFacts } from './host-bot-row-facts'
import { hostBotsTakePin } from './host-bot-listing'

type Target = {
  pairedHostId: string
  botId: string
  name: string
  pinned: boolean
  hostId: ExecutionHostId
}

/** A bot row's long press: Pin or Unpin, saved on the bot's own host as the desktop's row menu does.
 *  `actionsFor` is undefined where there is nothing to offer: a read-only list, or a host that is down
 *  or too old to keep a pin. It hands every bot row the same callback, so a row's memo holds. */
export type MobileBotRowActions = {
  actionsFor: (facts: MobileBotRowFacts, readOnly: boolean) => OpenBotRowActions | undefined
  sheet: ReactNode
}

type OpenBotRowActions = (item: Worktree, view?: WorktreeRowView) => void

export function useMobileBotRowActions(controller: HostScreenController): MobileBotRowActions {
  const t = useMobileTranslation()
  const { client, hostId, hostCapabilities } = controller
  const [target, setTarget] = useState<Target | null>(null)
  // A collapsed sidebar closes its sheets, as the group editor's do; so does a host that went down.
  if (target !== null && (controller.hidden || !hostBotsTakePin(controller.bots, target.hostId))) {
    setTarget(null)
  }
  // A list that turned read-only (its sign-in failed) while the sheet was open offers nothing.
  const current = target?.pairedHostId === hostId && !controller.isReadOnly ? target : null
  const open = useCallback<OpenBotRowActions>(
    (item, view) => {
      const facts = view?.botFacts
      if (hostId && facts) {
        setTarget({
          pairedHostId: hostId,
          botId: facts.botId,
          name: item.displayName,
          pinned: facts.pinned === true,
          hostId: facts.host?.id ?? LOCAL_EXECUTION_HOST_ID
        })
      }
    },
    [hostId]
  )
  const togglePin = (bot: Target) => {
    const scoped = client ? rpcClientForExecutionHost(client, hostCapabilities, bot.hostId) : null
    if (!scoped) {
      return
    }
    void botUpdate
      .request(
        scoped,
        { botId: bot.botId, updates: { pinnedAt: bot.pinned ? null : Date.now() } },
        { failWhenDisconnected: true }
      )
      .then(botUpdate.interpret)
      .then(() => controller.newBot.created(bot.hostId))
      .catch((error: unknown) =>
        controller.state.setActionError(
          botFailureMessage(error) ?? (error instanceof Error ? error.message : String(error))
        )
      )
  }
  return {
    actionsFor: (facts, readOnly) => {
      const on = facts.host?.id ?? LOCAL_EXECUTION_HOST_ID
      return hostId && !readOnly && hostBotsTakePin(controller.bots, on) ? open : undefined
    },
    sheet: (
      <ActionSheetModal
        visible={current !== null}
        title={current?.name}
        onClose={() => setTarget(null)}
        actions={
          current
            ? [botPinMenuAction({ t, pinned: current.pinned, onPress: () => togglePin(current) })]
            : []
        }
      />
    )
  }
}
