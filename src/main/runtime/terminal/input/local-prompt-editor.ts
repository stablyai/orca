import { isPromptEditorOpen } from '../../../providers/foreground/prompt-editor'
import { readLocalPtyRootPid } from '../wait/launched-agent-foreground'

/** Whether an agent in one of this computer's terminals waits for its prompt editor. */
export async function isLocalPromptEditorOpen(
  controller: Parameters<typeof readLocalPtyRootPid>[0],
  ptyId: string,
  afterMs?: number
): Promise<boolean> {
  const rootPid = await readLocalPtyRootPid(controller, ptyId).catch(() => undefined)
  return rootPid !== undefined && isPromptEditorOpen(rootPid, afterMs)
}
