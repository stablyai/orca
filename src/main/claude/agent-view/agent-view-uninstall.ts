import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { CLAUDE_AGENT_VIEW_PLUGIN } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { parseHooksJsonText } from '../../agent-hooks/installation/configuration/hooks-json-read'
import {
  existingHookTarget,
  resolveHookEntryPath,
  withRollingBackup
} from '../../agent-hooks/installation/hook-removal-paths'
import { getConfigPath } from '../hooks/hook-settings'
import { markerName, ownership } from './agent-view-binding-plan'
import { serializeClaudeAgentViewConfig } from './agent-view-config-lock'

export async function agentViewRemovalPaths(home: string): Promise<string[]> {
  const marker = join(home, markerName)
  const [entry, backup, legacy] = await Promise.all([
    existingHookTarget(marker, 'entry'),
    existingHookTarget(`${marker}.bak`, 'entry'),
    existingHookTarget(join(home, 'skills', CLAUDE_AGENT_VIEW_PLUGIN), 'entry')
  ])
  if (!entry && !legacy) {
    return backup ? [backup] : []
  }
  const [target, keys] = await Promise.all([
    existingHookTarget(marker, 'config'),
    existingHookTarget(join(home, 'keybindings.json'), 'config')
  ])
  // Legacy retirement can create the marker. The first disable can create its backup.
  return [
    ...withRollingBackup(entry ?? (await resolveHookEntryPath(marker))),
    ...(target && target !== entry ? withRollingBackup(target) : []),
    ...(keys ? withRollingBackup(keys) : []),
    ...(legacy ? [legacy] : [])
  ]
}

/** Uninstall only: disabling keeps the marker so a re-enable remembers opt-outs; none will come. */
export async function forgetClaudeAgentViewMarkers(
  homes: Iterable<string>,
  approve: (agent: string, paths: readonly string[]) => void
): Promise<void> {
  for (const configDir of homes) {
    const configPath = getConfigPath(undefined, configDir)
    await serializeClaudeAgentViewConfig(configPath, async () => {
      // The writer's rolling .bak of this marker holds only Orca's own state.
      for (const path of withRollingBackup(join(configDir, markerName))) {
        const target = await existingHookTarget(path, 'entry')
        if (!target) {
          continue
        }
        const marker = parseHooksJsonText(await readFile(target, 'utf8').catch(() => '{}'))
        if (marker?.owner === ownership.owner) {
          approve('claude', [target])
          await rm(target, { force: true })
        }
      }
    })
  }
}
