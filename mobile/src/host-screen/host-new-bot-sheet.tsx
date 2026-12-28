import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { MobileNewBotSheet } from '../bots/create/MobileNewBotSheet'
import { newBotComputers } from '../bots/create/new-bot-computers'
import { useOpenBotHome } from '../bots/chats/use-open-bot-home'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { newBotTargetClient } from './new-bot-target-client'
import type { HostScreenController } from './use-host-screen-controller'

/** The Bots header's New bot, made on the computer Runs on picks, then its Home opens as a bot row's does. */
export function HostNewBotSheet({ controller }: { controller: HostScreenController }) {
  const openBotHome = useOpenBotHome()
  const t = useMobileTranslation()
  const { bots, client, hidden, hostCapabilities, hostId, newBot, state } = controller
  const [collapseEpoch, setCollapseEpoch] = useState(0)
  const [wasHidden, setWasHidden] = useState(hidden)
  if (hidden !== wasHidden) {
    setWasHidden(hidden)
    if (hidden) {
      setCollapseEpoch((epoch) => epoch + 1)
    }
  }
  const collapseEpochRef = useRef(collapseEpoch)
  useLayoutEffect(() => {
    collapseEpochRef.current = collapseEpoch
  }, [collapseEpoch])
  const servers = state.serverWorkspaces.hosts
  const computers = useMemo(
    () =>
      newBotComputers({ desktopLabel: state.hostName, listings: bots, serverHosts: servers, t }),
    [state.hostName, bots, servers, t]
  )
  const botsOn = (target: string) =>
    bots.flatMap((listing) =>
      listing.kind === 'listed' && listing.hostId === target ? listing.bots : []
    )
  const clientFor = (target: string) =>
    newBotTargetClient({ client, hostCapabilities, target, servers })
  const epoch = collapseEpoch
  return (
    <MobileNewBotSheet
      visible={newBot.hostId !== null}
      computerId={newBot.hostId}
      computers={computers}
      botsOn={botsOn}
      clientFor={clientFor}
      pairedClientFor={() => clientFor(LOCAL_EXECUTION_HOST_ID)}
      onClose={() => {
        if (collapseEpochRef.current === epoch) {
          newBot.open(null)
        }
      }}
      onOpenBot={(bot, computer, homeDraft) => {
        if (collapseEpochRef.current !== epoch) {
          return
        }
        newBot.open(null)
        openBotHome({ pairedHostId: hostId, executionHost: computer.hostId }, bot, {
          homeDraft
        })
      }}
      onCreated={(bot, computer) => {
        newBot.created(computer.hostId)
        if (collapseEpochRef.current !== epoch) {
          return
        }
        newBot.open(null)
        openBotHome({ pairedHostId: hostId, executionHost: computer.hostId }, bot)
      }}
    />
  )
}
