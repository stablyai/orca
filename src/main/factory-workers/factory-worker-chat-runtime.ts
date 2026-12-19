import { z } from 'zod'
import { runProcess } from '@orca/process-host'
import type { FactoryWorkerPane } from '../../shared/factory-workers/factory-worker-chat'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  createFactoryWorkerChatSessions,
  type FactoryHerdrAgent
} from './factory-worker-chat-sessions'

const agentList = lazyZodSchema(() =>
  z.object({
    result: z.object({
      agents: z.array(
        z.object({
          pane_id: z.string(),
          name: z.string().nullish(),
          agent: z.string().nullish(),
          agent_status: z.string(),
          agent_session: z.object({ kind: z.string(), value: z.string() }).nullish()
        })
      )
    })
  })
)

async function herdr(session: string | null, args: string[]): Promise<string> {
  const result = await runProcess({
    program: process.env.HERDR_BIN_PATH ?? 'herdr',
    args: [...(session ? ['--session', session] : []), ...args],
    env: process.env,
    timeoutMs: 10_000,
    maxOutputBytes: 1024 * 1024,
    killOnOutputLimit: true
  })
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    throw new Error('herdr command failed')
  }
  return result.stdout
}

async function listAgents(session: string | null): Promise<FactoryHerdrAgent[]> {
  const parsed = agentList.parse(JSON.parse(await herdr(session, ['agent', 'list'])))
  return parsed.result.agents.map((row) => ({
    paneId: row.pane_id,
    name: row.name ?? null,
    kind: row.agent ?? null,
    status: row.agent_status,
    sessionId: row.agent_session?.kind === 'id' ? row.agent_session.value : null
  }))
}

export const factoryWorkerChatSessions = createFactoryWorkerChatSessions({
  listAgents,
  prompt: async (session, paneId, text) => {
    await herdr(session, ['agent', 'prompt', paneId, text])
  }
})

type OpenedListener = (pane: FactoryWorkerPane) => void
const openedListeners = new Set<OpenedListener>()

export function onFactoryWorkerPaneOpened(listener: OpenedListener): () => void {
  openedListeners.add(listener)
  return () => openedListeners.delete(listener)
}

export function announceFactoryWorkerPane(pane: FactoryWorkerPane): void {
  for (const listener of openedListeners) {
    listener(pane)
  }
}
