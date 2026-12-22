import { CODEX_MESSAGE_CONTROL_KEYS } from '../../../../shared/agent-session/options/codex-message-compiler'

/** Allowlist turn overrides so saved options cannot replace the thread's permission policy. */
const CODEX_TURN_OPTION_KEYS: ReadonlySet<string> = new Set(CODEX_MESSAGE_CONTROL_KEYS)

export function isCodexTurnOptionKey(key: string): boolean {
  return CODEX_TURN_OPTION_KEYS.has(key)
}
