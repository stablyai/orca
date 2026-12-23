import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { normalizePromptField } from '../../../../../../shared/agent-status/contracts/agent-status-field-normalization'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import {
  getTerminalHandoffSubmissionReceipt,
  isCodexPromptSubmission,
  subscribeTerminalHandoffSubmission,
  watchTerminalHandoffSubmissions
} from './terminal-handoff-submission-receipts'

type TerminalHandoffSubmission = {
  tabId: string
  leafId: string
  ptyId: string
  startedAt: number
  prompt: string
  signal: AbortSignal
}

/** Wait for Codex's UserPromptSubmit on the pane that received this handoff. */
export function waitForTerminalHandoffSubmission({
  tabId,
  leafId,
  ptyId,
  startedAt,
  prompt,
  signal
}: TerminalHandoffSubmission): Promise<boolean> {
  const paneKey = makePaneKey(tabId, leafId)
  const preview = normalizePromptField(prompt)
  if (signal.aborted || !preview) {
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolve) => {
    const stopWatching = watchTerminalHandoffSubmissions(paneKey)
    const finish = (confirmed: boolean): void => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      unsubscribeStore()
      unsubscribeReceipts()
      stopWatching()
      resolve(confirmed)
    }
    const onAbort = (): void => finish(false)
    const observe = (): void => {
      const state = useAppStore.getState()
      const boundPty = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId]
      if (boundPty !== undefined && boundPty !== ptyId) {
        finish(false)
        return
      }
      if (boundPty !== ptyId) {
        return
      }
      const receipt = getTerminalHandoffSubmissionReceipt(paneKey, ptyId)
      if (
        receipt?.paneKey === paneKey &&
        receipt.observedAt >= startedAt &&
        receipt.prompt === preview
      ) {
        finish(true)
        return
      }
      const status = state.agentStatusByPaneKey.get(paneKey)
      if (
        isCodexPromptSubmission(status) &&
        status.observation.observedAt >= startedAt &&
        normalizePromptField(status.prompt) === preview
      ) {
        finish(true)
      }
    }
    // Start at PTY admission, so quick submissions can be seen before the paste promise resolves.
    const timer = window.setTimeout(onAbort, 30_000)
    const unsubscribeStore = subscribeAppStoreKeys(
      ['terminalLayoutsByTabId', 'agentStatusByPaneKey'],
      observe
    )
    const unsubscribeReceipts = subscribeTerminalHandoffSubmission(paneKey, observe)
    signal.addEventListener('abort', onAbort, { once: true })
    observe()
  })
}
