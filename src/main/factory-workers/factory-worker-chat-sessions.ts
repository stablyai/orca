import {
  isFactoryWorkerName,
  prepareFactoryWorkerMessage,
  type FactoryWorkerPane,
  type FactoryWorkerSendResult
} from '../../shared/factory-workers/factory-worker-chat'

export type FactoryHerdrAgent = {
  paneId: string
  name: string | null
  kind: string | null
  status: string
  sessionId: string | null
}

export type FactoryWorkerChatDeps = {
  listAgents: (herdrSession: string | null) => Promise<FactoryHerdrAgent[]>
  prompt: (herdrSession: string | null, paneId: string, text: string) => Promise<void>
}

/** Opens a local terminal running `command`; resolves its PTY id. */
export type FactoryWorkerTerminalOpener = (request: {
  command: string
  title: string
}) => Promise<string>

type Attached = FactoryWorkerPane & {
  pluginKey: string
  paneId: string
  herdrSession: string | null
}

// Both go into a shell command line, so only plain characters pass.
const PANE_ID = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,119}$/
const SESSION_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/
const SENDABLE_STATUSES = new Set(['idle', 'working', 'done'])
const MAX_PANES = 64

const refused = (reason: string): FactoryWorkerSendResult => ({ ok: false, reason })

/**
 * Which PTYs are factory worker panes. Only `open` adds one, from what herdr itself lists, so a
 * plugin cannot nominate a terminal. Memory only: nothing here is persisted or resumable.
 */
export function createFactoryWorkerChatSessions(deps: FactoryWorkerChatDeps) {
  const panes = new Map<string, Attached>()

  const publicPane = ({ ptyId, name, agent, sessionId }: Attached): FactoryWorkerPane => ({
    ptyId,
    name,
    agent,
    sessionId
  })

  return {
    async open(
      request: { pluginKey: string; name: string; herdrSession: string | null },
      openTerminal: FactoryWorkerTerminalOpener
    ): Promise<FactoryWorkerPane> {
      const { pluginKey, name, herdrSession } = request
      if (!isFactoryWorkerName(name)) {
        throw new Error('not a factory worker')
      }
      if (herdrSession !== null && !SESSION_NAME.test(herdrSession)) {
        throw new Error('invalid herdr session name')
      }
      const worker = (await deps.listAgents(herdrSession)).find((entry) => entry.name === name)
      const agent = worker?.kind
      if (!worker?.sessionId || !PANE_ID.test(worker.paneId)) {
        throw new Error('no running factory worker with a session has this name')
      }
      if (agent !== 'claude' && agent !== 'codex') {
        throw new Error('chat supports Claude and Codex workers only')
      }
      const session = herdrSession ? `--session ${herdrSession} ` : ''
      const ptyId = await openTerminal({
        command: `herdr ${session}agent attach ${worker.paneId}`,
        title: name
      })
      const attached: Attached = {
        ptyId,
        name,
        agent,
        sessionId: worker.sessionId,
        pluginKey,
        paneId: worker.paneId,
        herdrSession
      }
      panes.set(ptyId, attached)
      const oldest = panes.keys().next()
      if (panes.size > MAX_PANES && !oldest.done) {
        panes.delete(oldest.value)
      }
      return publicPane(attached)
    },

    list: (): FactoryWorkerPane[] => [...panes.values()].map(publicPane),

    pluginKeyFor: (ptyId: string): string | null => panes.get(ptyId)?.pluginKey ?? null,

    /** Sends through `herdr agent prompt`, which addresses the agent and never a shell. */
    async send(ptyId: string, raw: string, granted: boolean): Promise<FactoryWorkerSendResult> {
      const pane = panes.get(ptyId)
      if (!pane) {
        return refused('This terminal is not a factory worker pane. Open the chat again.')
      }
      if (!granted) {
        return refused('The plugin no longer has permission to message factory workers.')
      }
      const message = prepareFactoryWorkerMessage(raw)
      if (!message.ok) {
        return refused(message.reason)
      }
      try {
        const worker = (await deps.listAgents(pane.herdrSession)).find(
          (entry) => entry.paneId === pane.paneId
        )
        if (
          !worker ||
          worker.name !== pane.name ||
          worker.kind !== pane.agent ||
          worker.sessionId !== pane.sessionId
        ) {
          return refused(`${pane.name} is no longer running this session. Nothing was sent.`)
        }
        // Why: Enter on a permission dialog would approve it.
        if (!SENDABLE_STATUSES.has(worker.status)) {
          return refused(`${pane.name} needs attention in the Raw Terminal. Nothing was sent.`)
        }
        await deps.prompt(pane.herdrSession, pane.paneId, message.text)
        return { ok: true }
      } catch {
        return refused('herdr did not answer, so the message may not have been sent.')
      }
    }
  }
}

export type FactoryWorkerChatSessions = ReturnType<typeof createFactoryWorkerChatSessions>
