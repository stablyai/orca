import type { KeptAcpAdoptedPrompt } from '../../process/acp-structured-connection'

/** The kept prompt each send binds after a restart: the active send first, then the steers sent
 *  behind it, oldest first. The newest prompts answer the newest sends, so binding runs from the
 *  end; a send left without a prompt gets none. */
export function bindKeptAcpPrompts(
  sendCount: number,
  prompts: readonly KeptAcpAdoptedPrompt[]
): (KeptAcpAdoptedPrompt | undefined)[] {
  const offset = prompts.length - sendCount
  return Array.from({ length: sendCount }, (_, index) =>
    offset + index >= 0 ? prompts[offset + index] : undefined
  )
}
