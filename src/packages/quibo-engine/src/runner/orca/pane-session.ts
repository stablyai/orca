import { z } from 'zod'
import { createLocalSocketOrcaTransport } from '../../orca-adapter/local-socket-transport'
import { ORCA_RPC_METHODS } from '../../orca-adapter/types'
import type { AgentSession, createSessionRecords, SessionRecord } from './session-records'

const tabList = z.object({
  tabs: z.array(
    z.looseObject({
      parentTabId: z.string().optional(),
      leafId: z.string().optional(),
      terminal: z.string().nullish(),
      agentStatus: z
        .looseObject({
          agentType: z.string().nullish(),
          providerSession: z
            .looseObject({ id: z.string(), transcriptPath: z.string().optional() })
            .nullish()
        })
        .nullish()
        .catch(null)
    })
  )
})

/** The agent session in the pane this run launched, or null: no other pane is ever considered. */
export function sessionInPane(
  reply: unknown,
  { paneKey, terminalHandle }: Pick<SessionRecord, 'paneKey' | 'terminalHandle'>
): AgentSession | null {
  const tab = tabList
    .parse(reply)
    .tabs.find((entry) =>
      paneKey
        ? `${entry.parentTabId}:${entry.leafId}` === paneKey
        : terminalHandle !== null && entry.terminal === terminalHandle
    )
  const session = tab?.agentStatus?.providerSession
  const agent = tab?.agentStatus?.agentType
  if (!session || !agent || !/^[\w.-]{1,100}$/.test(agent)) {
    return null
  }
  const { id, transcriptPath } = session
  return { agent, value: id, ...(transcriptPath ? { transcriptPath } : {}) }
}

export type FindPaneSession = (
  record: SessionRecord,
  userDataPath: string
) => Promise<AgentSession | null>

/** Asked of the running app, because the CLI does not print agent session ids. */
export const findPaneSession: FindPaneSession = async (record, userDataPath) => {
  const transport = createLocalSocketOrcaTransport({
    userDataPathForProfile: () => userDataPath,
    timeoutMs: 5000
  })
  const reply = await transport.call({
    profileId: 'local',
    method: ORCA_RPC_METHODS.sessionTabsList,
    params: { worktree: `id:${record.worktreeId}` }
  })
  return sessionInPane(reply, record)
}

/** Kept on disk while the pane is open. The first session seen in it is the one the run launched. */
export async function rememberPaneSession(
  host: { records: ReturnType<typeof createSessionRecords>; userDataPath: string },
  record: SessionRecord,
  find: FindPaneSession
): Promise<void> {
  if (record.agentSession || record.closed || record.result) {
    return
  }
  const found = await find(record, host.userDataPath).catch(() => null)
  if (!found) {
    return
  }
  record.agentSession = found
  const latest = await host.records.read(record.id)
  if (latest) {
    await host.records.write({ ...latest, agentSession: found })
  }
}
