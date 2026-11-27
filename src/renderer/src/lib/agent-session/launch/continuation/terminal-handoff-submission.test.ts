// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { waitForTerminalHandoffSubmission } from './terminal-handoff-submission'
import {
  getTerminalHandoffSubmissionReceipt,
  watchTerminalHandoffSubmissions
} from './terminal-handoff-submission-receipts'

const TAB_ID = 'tab-handoff-1'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const PANE_KEY = makePaneKey(TAB_ID, LEAF_ID)

function bindLeafPty(tabId: string, leafId: string, ptyId: string): void {
  useAppStore.setState({
    terminalLayoutsByTabId: {
      [tabId]: {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        ptyIdsByLeafId: { [leafId]: ptyId },
        expandedLeafId: null
      }
    }
  })
}

function applyCoalescedCodexSubmission(ptyId: string, prompt: string, observedAt: number): void {
  bindLeafPty(TAB_ID, LEAF_ID, ptyId)
  useAppStore.getState().transactAgentStatuses((transaction) => {
    transaction.apply({
      paneKey: PANE_KEY,
      payload: {
        state: 'working',
        agentType: 'codex',
        prompt,
        observation: {
          origin: 'hook',
          kind: 'transition',
          boundary: true,
          observedAt,
          authorityId: 'authority-1',
          incarnation: 1,
          revision: 1
        }
      },
      timing: { updatedAt: observedAt }
    })
    transaction.apply({
      paneKey: PANE_KEY,
      payload: {
        state: 'working',
        agentType: 'codex',
        prompt,
        toolName: 'exec_command',
        observation: {
          origin: 'hook',
          kind: 'transition',
          observedAt: observedAt + 5,
          authorityId: 'authority-1',
          incarnation: 1,
          revision: 2
        }
      },
      timing: { updatedAt: observedAt + 5 }
    })
  })
}

describe('waitForTerminalHandoffSubmission', () => {
  afterEach(() => {
    useAppStore.getState().removeAgentStatus(PANE_KEY)
    useAppStore.setState({ terminalLayoutsByTabId: {} })
  })

  it('confirms a Codex UserPromptSubmit even when a tool update overwrites it in the same batch', async () => {
    const prompt = 'Continue investigating the failing migration'
    const startedAt = 1_700_000_000_000
    const ptyId = 'pty-handoff-coalesced-live'
    bindLeafPty(TAB_ID, LEAF_ID, ptyId)

    const stopWatching = watchTerminalHandoffSubmissions(PANE_KEY)
    try {
      const controller = new AbortController()
      const waiting = waitForTerminalHandoffSubmission({
        tabId: TAB_ID,
        leafId: LEAF_ID,
        ptyId,
        startedAt,
        prompt,
        signal: controller.signal
      })

      applyCoalescedCodexSubmission(ptyId, prompt, startedAt + 10)

      expect(
        useAppStore.getState().agentStatusByPaneKey.get(PANE_KEY)?.observation?.boundary
      ).toBeUndefined()
      await expect(waiting).resolves.toBe(true)

      // A waiter that subscribes while the handoff watch is still active observes the preserved receipt.
      await expect(
        waitForTerminalHandoffSubmission({
          tabId: TAB_ID,
          leafId: LEAF_ID,
          ptyId,
          startedAt,
          prompt,
          signal: new AbortController().signal
        })
      ).resolves.toBe(true)
    } finally {
      stopWatching()
    }

    expect(getTerminalHandoffSubmissionReceipt(PANE_KEY, ptyId)).toBeUndefined()
  })

  it('ignores non-handoff submissions and clears cached receipts when pane status is removed', () => {
    const prompt = 'Regular non-handoff Codex prompt'
    const observedAt = 1_700_000_000_200
    const ptyId = 'pty-unwatched'

    applyCoalescedCodexSubmission(ptyId, prompt, observedAt)
    expect(getTerminalHandoffSubmissionReceipt(PANE_KEY, ptyId)).toBeUndefined()

    const stopWatching = watchTerminalHandoffSubmissions(PANE_KEY)
    try {
      applyCoalescedCodexSubmission(ptyId, prompt, observedAt + 10)
      expect(getTerminalHandoffSubmissionReceipt(PANE_KEY, ptyId)?.prompt).toBe(prompt)

      useAppStore.getState().removeAgentStatus(PANE_KEY)
      expect(getTerminalHandoffSubmissionReceipt(PANE_KEY, ptyId)).toBeUndefined()
    } finally {
      stopWatching()
    }
  })

  it('does not confirm when the receipt belongs to an older turn or another PTY', async () => {
    const prompt = 'Continue investigating the failing migration'
    const startedAt = 1_700_000_000_500
    const stopWatching = watchTerminalHandoffSubmissions(PANE_KEY)
    try {
      applyCoalescedCodexSubmission('pty-handoff-old-turn', prompt, startedAt - 1)

      const staleController = new AbortController()
      const staleWait = waitForTerminalHandoffSubmission({
        tabId: TAB_ID,
        leafId: LEAF_ID,
        ptyId: 'pty-handoff-old-turn',
        startedAt,
        prompt,
        signal: staleController.signal
      })
      staleController.abort()
      await expect(staleWait).resolves.toBe(false)

      bindLeafPty(TAB_ID, LEAF_ID, 'pty-handoff-replacement')
      const reboundController = new AbortController()
      await expect(
        waitForTerminalHandoffSubmission({
          tabId: TAB_ID,
          leafId: LEAF_ID,
          ptyId: 'pty-handoff-old-turn',
          startedAt: startedAt - 10,
          prompt,
          signal: reboundController.signal
        })
      ).resolves.toBe(false)
    } finally {
      stopWatching()
    }
  })
})
