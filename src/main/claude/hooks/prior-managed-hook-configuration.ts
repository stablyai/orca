import { readFile } from 'node:fs/promises'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { listClaudeProfileHomesAsync } from '../../claude-accounts/profiles/claude-profile-homes'
import { parseHooksJsonText } from '../../agent-hooks/installation/configuration/hooks-json-read'
import {
  CLAUDE_HOOK_SETTINGS,
  getConfigPath,
  getManagedScriptFileName,
  getStatusLineScriptFileName,
  OPENCLAUDE_HOOK_SETTINGS,
  removeManagedHooks,
  removeManagedStatusLine
} from './hook-settings'

/** Settings Remove touches account configs as well as the default home. */
export async function hasPriorManagedHookConfiguration(
  agent: 'claude' | 'openclaude'
): Promise<boolean> {
  const settings = agent === 'claude' ? CLAUDE_HOOK_SETTINGS : OPENCLAUDE_HOOK_SETTINGS
  const homes =
    agent === 'claude'
      ? await listClaudeProfileHomesAsync(getAppEnvironment().getPath('userData'), {
          rejectUnknown: true
        })
      : []
  for (const home of [undefined, ...homes]) {
    const raw = await readFile(getConfigPath(settings, home), 'utf8').catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (raw === null) {
      continue
    }
    const config = parseHooksJsonText(raw)
    if (
      !config ||
      removeManagedHooks(config, getManagedScriptFileName(settings)).changed ||
      removeManagedStatusLine(config, getStatusLineScriptFileName(settings)).changed
    ) {
      return true
    }
  }
  return false
}
