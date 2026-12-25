import { dirname, join } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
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
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

export async function reconcileClaudeAgentViewConfig(
  configPath: string,
  enabled: boolean,
  options?: { requireExistingDir?: boolean }
): Promise<void> {
  const requireDir = options?.requireExistingDir === true
  await refreshClaudeAgentView(configPath)
  await serializeClaudeAgentViewConfig(configPath, async () => {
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
    const write = (file: string, data: Record<string, unknown>, serialized?: string) =>
      writeHooksJsonAsync(file, data, { serialized, createParentDir: !requireDir })
    try {
      if (requireDir && !(await stat(configDir)).isDirectory()) {
        return
      }
      if (enabled) {
        const plan = config && planClaudeAgentViewInstall(raw, config, previous)
        if (!plan?.marker) {
          return
        }
        await write(markerPath, plan.marker)
        await write(path, plan.config, serializeClaudeAgentViewBindings(raw, plan.config))
      } else if (previous) {
        const plan = planClaudeAgentViewDisable(config, previous)
        await write(markerPath, plan.marker)
        if (raw !== null && plan.config && plan.removals.length > 0) {
          await write(path, plan.config, removeClaudeAgentViewBindings(raw, plan.removals))
        }
      }
    } catch (error) {
      if (!requireDir || !isDefinitiveAbsence(error)) {
        throw error
      }
    }
  })
}
