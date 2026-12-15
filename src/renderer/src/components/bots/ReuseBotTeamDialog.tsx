import { useEffect, useState } from 'react'
import { useHostBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { callBotRpc, ownBotHost } from '@/lib/bot-hosts'
import type { BotRosterEntry } from '../../../../shared/bot-roster'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { useBotHostProjects } from './BotProjectPicker'
import { ReuseBotTeamForm } from './ReuseBotTeamForm'
import { createBotTeamReuseRun } from './bot-team-reuse-run'

export function ReuseBotTeamDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const projects = useBotHostProjects(LOCAL_EXECUTION_HOST_ID)
  const bots = useHostBots(LOCAL_EXECUTION_HOST_ID)
  const groups = useBotGroups()
  const [summaries, setSummaries] = useState<ReadonlyMap<string, string>>(new Map())

  useEffect(() => {
    const controller = new AbortController()
    void callBotRpc<{ bots: BotRosterEntry[] }>(
      ownBotHost(),
      'bots.roster',
      { withoutChats: true },
      { signal: controller.signal }
    )
      .then(({ bots }) => {
        setSummaries(
          new Map(bots.flatMap((bot) => (bot.specialty ? [[bot.id, bot.specialty] as const] : [])))
        )
      })
      .catch(() => {
        // A summary is optional. The owner can always write a purpose from scratch.
      })
    return () => controller.abort()
  }, [])

  return (
    <ReuseBotTeamForm
      projects={projects}
      bots={bots}
      groups={groups.filter((group) => group.hostId === LOCAL_EXECUTION_HOST_ID)}
      summaries={summaries}
      createRun={createBotTeamReuseRun}
      onClose={onClose}
    />
  )
}
