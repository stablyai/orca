import { isRecord } from '../../../../agent-status/child-work/agent-status-child-work-value-guards'
import { readNodeFileWithinLimit } from '../../../../file-content/node-bounded-file-reader'
import type { AgentHookEventPayload as HookRow } from '../../../listener-event'
import type { HookListenerState } from '../../../listener-state'
import {
  claudeSubagentLabel,
  readClaudeSubagentNameOrDescription
} from '../lifecycle/claude-subagent-label'
import type { TrackedClaudeSubagent } from '../lifecycle/claude-subagent-roster'
import { claudeSubagentMetadataPath } from './claude-subagent-transcript-path'

const METADATA_MAX_BYTES = 64 * 1024

type Pane = {
  state: HookListenerState
  /** Its pane key follows a moved pane. */
  entry: { readonly paneKey: string; readonly parent: { readonly path: string } }
  /** The pane's row while its session still owns it. */
  row: () => HookRow | undefined
  host: { publish: (row: HookRow) => void }
}

/** Each run's one read at a time. `again`: a later hook came during it. `done`: the file was read whole. */
const readsByRun = new WeakMap<TrackedClaudeSubagent, 'reading' | 'again' | 'done'>()

/** Called with each accepted hook's row. Claude writes the metadata file after SubagentStart returns and before it
 *  queries the model, so a new agent's next hook finds it; the start read serves a resumed agent. */
export function readMissingClaudeSubagentLabel(pane: Pane, { toolAgentId }: HookRow): void {
  if (toolAgentId !== undefined) {
    void readLabel(pane, toolAgentId).catch((error: unknown) => {
      console.error('[agent-hooks] subagent label read failed:', error)
    })
  }
}

async function readLabel(pane: Pane, id: string): Promise<void> {
  const { state, entry } = pane
  const tracked = state.claudeSubagentRosterByPaneKey.get(entry.paneKey)?.get(id)
  const path = claudeSubagentMetadataPath(entry.parent.path, id)
  if (!tracked || !path || !lacksLabel(pane, id, tracked)) {
    return
  }
  const read = readsByRun.get(tracked)
  if (read) {
    if (read === 'reading') {
      readsByRun.set(tracked, 'again')
    }
    return
  }
  let metadata: Record<string, unknown> | undefined
  do {
    readsByRun.set(tracked, 'reading')
    metadata = await readMetadata(path)
  } while (!metadata && readsByRun.get(tracked) === 'again')
  if (!metadata) {
    readsByRun.delete(tracked)
    return
  }
  readsByRun.set(tracked, 'done')
  const label = readClaudeSubagentNameOrDescription(metadata)
  if (label && lacksLabel(pane, id, tracked)) {
    tracked.description = label
    publishLabel(pane, id, label)
  }
}

/** Whether this run is still tracked and nothing has named it yet. */
function lacksLabel({ state, entry }: Pane, id: string, tracked: TrackedClaudeSubagent): boolean {
  const launched = state.claudeLaunchedBackgroundTasksByPaneKey.get(entry.paneKey)
  return (
    state.claudeSubagentRosterByPaneKey.get(entry.paneKey)?.get(id) === tracked &&
    !claudeSubagentLabel({ id, description: tracked.description, launched })
  )
}

/** Undefined while the file is missing or unreadable. */
async function readMetadata(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const { buffer } = await readNodeFileWithinLimit(path, METADATA_MAX_BYTES, {
      regularFileOnly: true
    })
    const metadata: unknown = JSON.parse(buffer.toString('utf8'))
    return isRecord(metadata) ? metadata : undefined
  } catch {
    return undefined
  }
}

/** Restates the row with only this label changed; its hook name still holds or releases a permission wait. */
function publishLabel(pane: Pane, id: string, description: string): void {
  const row = pane.row()
  // A new row would end a main-agent Stop's pending transcript reads, so there the next hook carries the label.
  if (row?.toolAgentId === undefined) {
    return
  }
  const { subagents } = row.payload
  if (subagents?.some((shown) => shown.id === id && shown.description !== description)) {
    pane.host.publish({
      ...row,
      hasExplicitPrompt: undefined,
      opensTurn: undefined,
      payload: {
        ...row.payload,
        subagents: subagents.map((shown) => (shown.id === id ? { ...shown, description } : shown))
      }
    })
  }
}
