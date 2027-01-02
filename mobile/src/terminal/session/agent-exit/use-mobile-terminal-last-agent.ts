import { useState } from 'react'

/** The agent last seen in each terminal: a confirmed return to the shell drops the tab's agent status, and the
 *  exit offer still needs to know which agent left, also after switching tabs and back. */
export function useMobileTerminalLastAgent(
  terminal: string | null,
  agent: string | null
): string | null {
  const [seen, setSeen] = useState<ReadonlyMap<string, string>>(() => new Map())
  if (terminal && agent && seen.get(terminal) !== agent) {
    setSeen(new Map(seen).set(terminal, agent))
  }
  if (!terminal) {
    return null
  }
  return agent ?? seen.get(terminal) ?? null
}
