import { removeFolderContextFile } from '../../../acp/launch/acp-folder-context-file'

const MAX_INSTRUCTION_BYTES = 100 * 1024

export async function prepareZcodeInstructions(cwd: string, text: string | null) {
  if (text && Buffer.byteLength(text) > MAX_INSTRUCTION_BYTES) {
    throw new Error(
      "This chat's instructions exceed ZCode's 100 KB limit. Shorten them before starting the chat."
    )
  }

  // Older Orca builds left ZCode's managed block in the shared workspace.
  await removeFolderContextFile(cwd, 'AGENTS.md', 'ZCode')
  return text ? `<orca_context>\n${text}\n</orca_context>\n\n` : undefined
}
