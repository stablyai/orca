import { useState } from 'react'

/** The agent last seen in this terminal: a confirmed return to the shell drops the tab's agent status, and the
 *  exit offer still needs to know which agent left. */
export function useMobileTerminalLastAgent(
  terminal: string | null,
  agent: string | null
): string | null {
  const [seen, setSeen] = useState<{ terminal: string; agent: string } | null>(null)
  if (terminal && agent && (seen?.terminal !== terminal || seen.agent !== agent)) {
    setSeen({ terminal, agent })
  }
  if (!terminal) {
    return null
  }
  return agent ?? (seen?.terminal === terminal ? seen.agent : null)
}
