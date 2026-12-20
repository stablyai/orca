import { dirname, join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { parseHooksJsonText } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJsonAsync } from '../../agent-hooks/installation/configuration/hooks-json-write-async'
import {
  parseClaudeAgentViewBindings,
  removeClaudeAgentViewBindings,
  serializeClaudeAgentViewBindings
} from './agent-view-keybindings'
import {
  ownership,
  markerName,
  planClaudeAgentViewInstall,
  planClaudeAgentViewDisable
} from './agent-view-binding-plan'
import { refreshClaudeAgentView } from './agent-view-install'
import { serializeClaudeAgentViewConfig } from './agent-view-config-lock'

export type ClaudeAgentViewReconcileOutcome =
  | { status: 'installed' | 'cleaned' | 'noop' }
  | { status: 'unresolved'; path: string; detail: string }

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

export async function reconcileClaudeAgentViewConfig(
  configPath: string,
  enabled: boolean
): Promise<ClaudeAgentViewReconcileOutcome> {
  await refreshClaudeAgentView(configPath)
  let outcome: ClaudeAgentViewReconcileOutcome = { status: 'noop' }
  await serializeClaudeAgentViewConfig(configPath, async () => {
    const configDir = dirname(configPath)
    const markerPath = join(configDir, markerName)
    const markerRaw = await readOptional(markerPath)
    const previous = markerRaw === null ? undefined : parseHooksJsonText(markerRaw)
    if (!enabled && markerRaw !== null && previous === null) {
      outcome = {
        status: 'unresolved',
        path: markerPath,
        detail: 'Could not parse Claude Agent View marker; left unchanged.'
      }
      return
    }
    if (!enabled && previous?.owner !== ownership.owner) {
      return
    }
    const path = join(configDir, 'keybindings.json')
    const raw = await readOptional(path)
    const config = parseClaudeAgentViewBindings(raw)
    if (enabled) {
      if (!config) {
        outcome = {
          status: 'unresolved',
          path,
          detail: 'Could not parse Claude keybindings.json; left unchanged.'
        }
        return
      }
      const plan = planClaudeAgentViewInstall(raw, config, previous)
      if (!plan.marker) {
        return
      }
      await writeHooksJsonAsync(markerPath, plan.marker)
      await writeHooksJsonAsync(path, plan.config, {
        serialized: serializeClaudeAgentViewBindings(raw, plan.config)
      })
      outcome = { status: 'installed' }
    } else if (previous) {
      const plan = planClaudeAgentViewDisable(config, previous)
      await writeHooksJsonAsync(markerPath, plan.marker)
      if (!config) {
        outcome = {
          status: 'unresolved',
          path,
          detail: 'Could not parse Claude keybindings.json; left unchanged.'
        }
        return
      }
      if (raw !== null && plan.config && plan.removals.length > 0) {
        await writeHooksJsonAsync(path, plan.config, {
          serialized: removeClaudeAgentViewBindings(raw, plan.removals)
        })
        outcome = { status: 'cleaned' }
      }
    }
  })
  return outcome
}
