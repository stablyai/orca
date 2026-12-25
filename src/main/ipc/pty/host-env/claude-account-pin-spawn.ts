import { stat } from 'node:fs/promises'
import {
  CLAUDE_ACCOUNT_PIN_ENV,
  decodeClaudeAccountPin
} from '../../../../shared/agent-accounts/claude/claude-account-pin'

/** Whether a spawn on this host lays the Claude account pin its env carries over the selection. A
 *  folder pin whose account was removed would launch Claude signed out, in a folder Claude
 *  recreates, so that terminal takes the selection again. */
export async function appliesHostClaudePin(
  env: Record<string, string> | undefined,
  spawn: { connectionId?: string | null; runtime?: 'host' | 'wsl' }
): Promise<boolean> {
  const pin = decodeClaudeAccountPin(env?.[CLAUDE_ACCOUNT_PIN_ENV])
  if (!pin || spawn.connectionId || spawn.runtime !== 'host') {
    return false
  }
  if (pin.kind !== 'config-dir') {
    return true
  }
  return stat(pin.configDir).then(
    (info) => info.isDirectory(),
    () => false
  )
}

/** The selection's Claude auth for a spawn. A pin replaces the selection's folder, so a selected
 *  account that fails setup cannot block a pinned spawn. */
export function prepareClaudeAuthBesidePin<Target, Auth>(
  prepare: (target: Target) => Promise<Auth>,
  target: Target,
  pinned: boolean
): Promise<Auth | null> {
  return pinned
    ? Promise.resolve()
        .then(() => prepare(target))
        .catch(() => null)
    : prepare(target)
}
