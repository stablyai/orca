import React, { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { readBotHostListed, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { isSameBot } from '@/lib/bot-hosts'
import {
  closeLinearSetup,
  expandLinearSetup,
  minimizeLinearSetup,
  type LinearSetupRecord
} from '@/lib/bot-linear-setup-record'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { BotLinearSetupDialog } from './BotLinearSetupDialog'

/** The Linear setup in progress, mounted outside the sidebar so closing it never drops sign-in. */
export function LinearSetupSurface({
  record
}: {
  record: LinearSetupRecord
}): React.JSX.Element | null {
  // Minimized still counts: an "Open Orca" return lands here instead of sending the owner to Settings.
  useConnectorSetupOpen(true)
  const bot = useBots().find((candidate) => isSameBot(candidate, record.bot))
  const sawBotRef = useRef(false)
  if (bot) {
    sawBotRef.current = true
  }
  // Its host listed its bots without it (or it vanished after being listed): the bot was deleted.
  const hostListed = useSyncExternalStore(subscribeToBotChanges, () =>
    readBotHostListed(record.bot.hostId)
  )
  const gone = !bot && (hostListed || sawBotRef.current)
  useEffect(() => {
    if (gone) {
      closeLinearSetup()
    }
  }, [gone])
  const aside = useMemo(
    () => ({
      away: record.surface === 'pill',
      stepAside: minimizeLinearSetup,
      comeBack: expandLinearSetup
    }),
    [record.surface]
  )
  if (!bot) {
    return null
  }
  return (
    <BotLinearSetupDialog
      bot={bot}
      workspaceId={record.workspaceId}
      open
      aside={aside}
      onOpenChange={(next) => {
        if (!next) {
          closeLinearSetup({ cancel: false })
        }
      }}
    />
  )
}
