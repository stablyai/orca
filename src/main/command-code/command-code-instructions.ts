import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'

// Command Code takes per-chat instructions through a mod's appendSystemPrompt hook. The mod lives
// in this chat's own folder, so concurrent chats never share or replace each other's text.
export const deliverCommandCodeInstructions: AcpInstructionsDelivery = {
  eachStart: true,
  launch: async ({ text, emptyFolder }) => {
    const folder = await emptyFolder()
    const modPath = join(folder, 'orca-instructions.ts')
    const release = () => rm(folder, { recursive: true, force: true }).catch(() => undefined)
    try {
      await writeFile(
        modPath,
        `export default function (cmd) {\n  cmd.hooks({ appendSystemPrompt: () => ${JSON.stringify(text)} })\n}\n`,
        { mode: 0o600 }
      )
      return { args: ['--mod', modPath], release }
    } catch (error) {
      await release()
      throw error
    }
  }
}
