// Serialized desktop confirmation dialog for restricted agent-to-agent messages.
import { BrowserWindow, dialog } from 'electron'
import type {
  AgentPeerApprovalDecision,
  AgentPeerApprovalPrompt
} from '../runtime/agent-conversations/agent-peer-approval'

let queue: Promise<unknown> = Promise.resolve()

async function askWithDialog(prompt: AgentPeerApprovalPrompt): Promise<AgentPeerApprovalDecision> {
  const parent = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed())
  try {
    const { response } = parent
      ? await dialog.showMessageBox(parent, prompt.dialog)
      : await dialog.showMessageBox(prompt.dialog)
    return response === 1
      ? { allowed: true, via: 'dialog' }
      : { allowed: false, reason: 'declined' }
  } catch {
    return { allowed: false, reason: 'unavailable' }
  }
}

export function decideAgentPeerMessageApproval(
  prompt: AgentPeerApprovalPrompt
): Promise<AgentPeerApprovalDecision> {
  const next = queue.then(() => askWithDialog(prompt))
  queue = next.catch(() => undefined)
  return next
}
