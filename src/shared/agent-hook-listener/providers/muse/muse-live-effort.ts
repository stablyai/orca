import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readAgentEffortLevel } from '../../../agent-launch/choices/agent-effort-level'
import { resolveXdgAppConfigDirectory } from '../../../agent-launch/environment/xdg-app-config-directory'
import type { AgentProviderSessionMetadata } from '../../../agent-session/lifecycle/agent-session-resume'
import type { HookListenerState } from '../../listener-state'
import { record, type JsonRecord } from '../codex/codex-rollout-jsonl-format'

export type MuseLiveEffort = {
  /** `null` once Muse may run a level Orca cannot name. */
  value?: string | null
  /** This Muse logs the effort it runs; one that has never fetched its feature flags does not. */
  isLogged?: boolean
}

/** Muse saves `--reasoning-effort` as the general level but runs it over the model's own, so a differing pair is ambiguous. */
export async function readMuseStartingEffort(
  effort: MuseLiveEffort,
  model: string | undefined
): Promise<void> {
  try {
    const path = join(resolveXdgAppConfigDirectory(process.env, homedir(), 'muse'), 'settings.json')
    const settings = record(JSON.parse(await readFile(path, 'utf8')))
    const general = readAgentEffortLevel(settings?.reasoning_effort)
    const byModel = record(settings?.model_reasoning_efforts)
    const forModel = readAgentEffortLevel(model ? byModel?.[model] : undefined)
    if (effort.value === undefined && (forModel === undefined || forModel === general)) {
      effort.value = general
    }
  } catch {
    // Without readable settings the effort stays unknown until Muse logs it.
  }
}

export function noteMuseEffortRecord(effort: MuseLiveEffort, entry: JsonRecord): void {
  const payload = record(entry.payload)
  const event = record(payload?.record)
  if (payload?.kind === 'reasoning_effort_reconfigure') {
    // The log spells `xhigh` as `x_high`.
    const level = event?.effective === 'x_high' ? 'xhigh' : event?.effective
    effort.value = readAgentEffortLevel(level) ?? null
    effort.isLogged = true
  } else if (
    payload?.kind === 'command_invoked' &&
    event?.command === '/effort' &&
    !effort.isLogged
  ) {
    // Nothing says whether the picker was confirmed, and other sessions save to the same settings.
    effort.value = null
  }
}

export function withMuseLiveEffort(
  state: HookListenerState,
  paneKey: string,
  session: AgentProviderSessionMetadata
): AgentProviderSessionMetadata {
  const log = state.musePaneStateByPaneKey.get(paneKey)?.log
  const effort = log?.sessionId === session.id ? log.effort.value : undefined
  if (effort === null) {
    const { effort: _outdated, ...withoutEffort } = session
    return withoutEffort
  }
  return effort ? { ...session, effort } : session
}
