import { useState, type ReactNode } from 'react'
import { Alert } from 'react-native'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import type { HostScreenController } from '../host-screen/use-host-screen-controller'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerError } from '../platform/haptics/haptics'
import { rpcClientForExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { botPinMenuAction } from './bot-group-menu-actions'
import { botUpdate } from './bot-sheet-operations'
import type { MobileBotRowFacts } from './host-bot-row-facts'

type Target = {
  pairedHostId: string
  botId: string
  name: string
  pinned: boolean
  hostId: ExecutionHostId
  down: boolean
}

/** A bot row's long press: Pin or Unpin, saved on the bot's own host as the desktop's row menu does. */
export function useMobileBotRowActions(controller: HostScreenController): {
  show: (name: string, facts: MobileBotRowFacts) => void
  sheet: ReactNode
} {
  const t = useMobileTranslation()
  const { client, hostId, hostCapabilities } = controller
  const [target, setTarget] = useState<Target | null>(null)
  const current = target?.pairedHostId === hostId ? target : null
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
      .then(controller.newBot.created)
      .catch((error: unknown) => {
        triggerError()
        Alert.alert(error instanceof Error ? error.message : String(error))
      })
  }
  return {
    show: (name, facts) => {
      if (hostId) {
        setTarget({
          pairedHostId: hostId,
          botId: facts.botId,
          name,
          pinned: facts.pinned === true,
          hostId: facts.host?.id ?? LOCAL_EXECUTION_HOST_ID,
          down: facts.host?.word !== undefined
        })
      }
    },
    sheet: (
      <ActionSheetModal
        visible={current !== null}
        title={current?.name}
        onClose={() => setTarget(null)}
        actions={
          current
            ? [
                {
                  ...botPinMenuAction({
                    t,
                    pinned: current.pinned,
                    onPress: () => togglePin(current)
                  }),
                  disabled: current.down
                }
              ]
            : []
        }
      />
    )
  }
}
