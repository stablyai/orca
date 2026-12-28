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
  planClaudeAgentViewDisable,
  removedClaudeAgentViewShortcut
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

async function removedPersonalShortcut(dir: string): Promise<boolean> {
  const raw = await readOptional(join(dir, markerName))
  const marker = raw && parseHooksJsonText(raw)
  if (!marker) {
    return false
  }
  const config = parseClaudeAgentViewBindings(await readOptional(join(dir, 'keybindings.json')))
  return removedClaudeAgentViewShortcut(config, marker)
}

export async function reconcileClaudeAgentViewConfig(
  configPath: string,
  enabled: boolean,
  personalDir?: string
): Promise<void> {
  await refreshClaudeAgentView(configPath)
  await serializeClaudeAgentViewConfig(configPath, async () => {
    const configDir = dirname(configPath)
    const markerPath = join(configDir, markerName)
    const markerRaw = await readOptional(markerPath)
    const previous = markerRaw === null ? undefined : parseHooksJsonText(markerRaw)
    const install = enabled && (!personalDir || !(await removedPersonalShortcut(personalDir)))
    if (!install && previous?.owner !== ownership.owner) {
      return
    }
    const path = join(configDir, 'keybindings.json')
    const raw = await readOptional(path)
    const config = parseClaudeAgentViewBindings(raw)
    if (install) {
      if (!config) {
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
          expectedRaw: raw,
          serialized: removeClaudeAgentViewBindings(raw, plan.removals)
        })
      }
    }
  })
}
