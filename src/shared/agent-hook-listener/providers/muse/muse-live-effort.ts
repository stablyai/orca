import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readAgentEffortLevel } from '../../../agent-launch/choices/agent-effort-level'
import { resolveXdgAppConfigDirectory } from '../../../agent-launch/environment/xdg-app-config-directory'
import type { AgentProviderSessionMetadata } from '../../../agent-session/lifecycle/agent-session-resume'
import type { HookListenerState } from '../../listener-state'
import { record, type JsonRecord } from '../codex/codex-rollout-jsonl-format'

// Muse logs `/effort` when its picker opens and saves the choice once the user confirms it.
const EFFORT_PICK_LIMIT_MS = 2 * 60 * 1000
const SAVE_CLOCK_SLACK_MS = 1_000

export type MuseLiveEffort = {
  value?: string
  /** When `/effort` last ran, until the choice it saved is read. */
  changedAt?: number
  isReadingSave?: boolean
}

async function readSavedEfforts(model: string | undefined) {
  try {
    const path = join(resolveXdgAppConfigDirectory(process.env, homedir(), 'muse'), 'settings.json')
    const savedAt = (await stat(path)).mtimeMs
    const settings = record(JSON.parse(await readFile(path, 'utf8')))
    const byModel = record(settings?.model_reasoning_efforts)
    return {
      savedAt,
      forModel: readAgentEffortLevel(model ? byModel?.[model] : undefined),
      general: readAgentEffortLevel(settings?.reasoning_effort)
    }
  } catch {
    return undefined
  }
}

/** Muse saves `--reasoning-effort` as the general level but runs it over the model's own, so a differing pair is ambiguous. */
export async function readMuseStartingEffort(
  effort: MuseLiveEffort,
  model: string | undefined
): Promise<void> {
  const saved = await readSavedEfforts(model)
  if (saved && (saved.forModel === undefined || saved.forModel === saved.general)) {
    effort.value ??= saved.general
  }
}

export function noteMuseEffortRecord(effort: MuseLiveEffort, entry: JsonRecord): void {
  const payload = record(entry.payload)
  const event = record(payload?.record)
  if (payload?.kind === 'reasoning_effort_reconfigure') {
    effort.value = readAgentEffortLevel(event?.effective) ?? effort.value
    effort.changedAt = undefined
  } else if (
    payload?.kind === 'command_invoked' &&
    event?.command === '/effort' &&
    typeof entry.recorded_at === 'number'
  ) {
    effort.changedAt = entry.recorded_at / 1000
  }
}

/** Reads a logged `/effort` choice from Muse's settings; other sessions save there too, so only a save made with it counts. */
export async function settleMuseEffortChange(
  effort: MuseLiveEffort,
  model: string | undefined
): Promise<void> {
  const { changedAt } = effort
  if (changedAt === undefined || effort.isReadingSave) {
    return
  }
  effort.isReadingSave = true
  const saved = await readSavedEfforts(model)
  effort.isReadingSave = false
  if (effort.changedAt !== changedAt) {
    return
  }
  if (
    saved?.forModel &&
    saved.savedAt >= changedAt - SAVE_CLOCK_SLACK_MS &&
    saved.savedAt <= changedAt + EFFORT_PICK_LIMIT_MS
  ) {
    effort.value = saved.forModel
    effort.changedAt = undefined
  } else if (Date.now() > changedAt + EFFORT_PICK_LIMIT_MS) {
    effort.changedAt = undefined
  }
}

export function withMuseLiveEffort(
  state: HookListenerState,
  paneKey: string,
  session: AgentProviderSessionMetadata
): AgentProviderSessionMetadata {
  const log = state.musePaneStateByPaneKey.get(paneKey)?.log
  const effort = log?.sessionId === session.id ? log.effort.value : undefined
  return effort ? { ...session, effort } : session
}
