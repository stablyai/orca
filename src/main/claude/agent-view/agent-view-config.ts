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
  enabled: boolean,
  shouldContinue?: () => boolean
): Promise<void> {
  if (enabled && shouldContinue && !shouldContinue()) {
    return
  }
  await refreshClaudeAgentView(configPath)
  await serializeClaudeAgentViewConfig(configPath, async () => {
    if (enabled && shouldContinue && !shouldContinue()) {
      return
    }
    const configDir = dirname(configPath)
    const markerPath = join(configDir, markerName)
    const markerRaw = await readOptional(markerPath)
    const previous = markerRaw === null ? undefined : parseHooksJsonText(markerRaw)
    if (!enabled && previous?.owner !== ownership.owner) {
      return
    }
    const path = join(configDir, 'keybindings.json')
    const raw = await readOptional(path)
    const config = parseClaudeAgentViewBindings(raw)
    if (enabled) {
      if (!config || (shouldContinue && !shouldContinue())) {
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
    } else if (previous) {
      const plan = planClaudeAgentViewDisable(config, previous)
      await writeHooksJsonAsync(markerPath, plan.marker)
      if (raw !== null && plan.config && plan.removals.length > 0) {
        await writeHooksJsonAsync(path, plan.config, {
          serialized: removeClaudeAgentViewBindings(raw, plan.removals)
        })
      }
    }
  })
}
