import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { journalSqlReads } from '../../native-chat/agent-session-journal/journal-sql-reads'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

type Runtime = Pick<OrcaRuntimeService, 'getAgentStatusRowsForPane' | 'terminalRunFacts'>

const chatReaders = () => getStructuredAgentSessionHost()?.deps.journalDatabase.readers
const ends = new Map<string, Promise<number | null>>()

async function isOnlyRunInChat(chat: string, readers: ReturnType<typeof chatReaders>) {
  if (!readers) {
    return false
  }
  const reads = journalSqlReads(readers, chat)
  const [sends, queue, asked] = await Promise.all([
    reads.sendFingerprints(),
    reads.queue({ kind: 'list', facts: { reopenFloor: null } }),
    readers.database({ kind: 'async-question-chats', sessionIds: [chat] })
  ])
  return (
    sends.length === 1 &&
    'cards' in queue &&
    queue.cards.length === 0 &&
    'sessionIds' in asked &&
    asked.sessionIds?.length === 0
  )
}

function isOnlyRunInTerminal(runtime: Runtime, pane: string, pty: string): boolean {
  const rows = runtime.getAgentStatusRowsForPane(pane).filter((row) => !row.providerSessionOnly)
  return (
    rows.length > 0 &&
    // A turn that ended in an error completes its run too.
    rows.every((r) => r.state === 'done' && (r.mainAgent?.outcome ?? 'success') === 'success') &&
    runtime.terminalRunFacts.read(pty, undefined).freshSpawn &&
    runtime.terminalRunFacts.readLastTypedInputAt(pty) === null
  )
}

/** Keeps when a scheduled run ended, if it ended well in its own session and nobody else wrote there. */
export function noteRunEnd(
  runtime: Runtime,
  automations: readonly Automation[],
  run: AutomationRun,
  readers = chatReaders()
): void {
  const { chatSessionId: chat, terminalPaneKey: pane, terminalPtyId: pty } = run
  const automation = automations.find(({ id }) => id === run.automationId)
  const ownSession = automation && !automation.bot && !automation.reuseSession
  if (run.status !== 'completed' || run.trigger !== 'scheduled' || !ownSession) {
    return
  }
  const end = Date.now()
  if (chat) {
    const only = isOnlyRunInChat(chat, readers).catch(() => false)
    ends.set(
      chat,
      only.then((yes) => (yes ? end : null))
    )
  } else if (pane && pty && isOnlyRunInTerminal(runtime, pane, pty)) {
    ends.set(pane, Promise.resolve(end))
  }
}

/** The ends kept since this host started, by pane or chat. */
export async function listRunEnds(): Promise<Record<string, number>> {
  const kept = await Promise.all([...ends].map(async ([key, end]) => ({ key, end: await end })))
  return Object.fromEntries(kept.flatMap(({ key, end }) => (end === null ? [] : [[key, end]])))
}
