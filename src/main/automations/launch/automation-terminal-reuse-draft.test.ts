import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { Repo } from '#shared/repository/repo-types'
import { temporaryDirectories } from '../../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { startHeldPromptPane } from '../../runtime/terminal/input/held-agent-prompt-pane.test-support'
import { createAutomationLaunchGate } from './automation-launch-gate'
import { sendToReusableSession } from './automation-terminal-reuse'

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const RULE = '─'.repeat(80)
const claude = (text: string): string =>
  `\x1b]0;✳ Claude Code\x07\x1b[?2004h\x1b[2J\x1b[H● Ready.\r\n${RULE}\r\n❯ ${text}\x1b7\r\n${RULE}\r\n  ? for shortcuts\x1b8`

const repo: Repo = {
  id: 'r1',
  path: '/repo',
  displayName: 'repo',
  badgeColor: '#fff',
  addedAt: 1,
  connectionId: null
}

// Regression: a scheduled run pasted its prompt behind a sentence somebody was still typing and sent both.
it.each([
  { typed: 'please do not', sends: false },
  { typed: '', sends: true }
])('a run into a terminal whose input box holds "$typed" sends=$sends', async (example) => {
  const pane = await startHeldPromptPane({
    agent: 'claude',
    idleScreen: claude(example.typed),
    afterPaste: `${claude(`${example.typed}Check status`)}\x1b[?25h`,
    onEnter: () => claude('')
  })
  try {
    const { runtime, handle } = pane
    // No process or hooks run behind this pane, so say what they would: Claude is there and its last turn ended.
    vi.spyOn(runtime.parts.agents, 'readLaunchedAgentForeground').mockResolvedValue('agent')
    vi.spyOn(runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(handle)
    vi.spyOn(runtime.parts.agents, 'getAgentStatusRowsForPane').mockReturnValue([
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse reads only these status fields.
      {
        paneKey: 'pane-1',
        state: 'done',
        agentType: 'claude',
        receivedAt: 1
      } as AgentStatusIpcPayload
    ])
    // The agent goes to work and comes back to its input box.
    await pane.paint('\x1b]0;⠂ Claude Code\x07')
    await pane.paint(claude(example.typed))
    const sent = sendToReusableSession(
      runtime,
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse reads only these automation fields.
        automation: { id: 'auto-1', agentId: 'claude', workspaceId: 'wt-claude' } as Automation,
        run: { id: 'run-2' },
        runs: [
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse reads only these run fields.
          {
            id: 'run-1',
            automationId: 'auto-1',
            workspaceId: 'wt-claude',
            status: 'completed',
            terminalPaneKey: 'pane-1',
            terminalPtyId: 'pty-claude',
            createdAt: 1
          } as AutomationRun
        ],
        text: 'Check status',
        target: { ok: true, cwd: repo.path, repo },
        gate: createAutomationLaunchGate(() => true)
      },
      null,
      'local'
    )
    if (example.sends) {
      await expect(sent).resolves.toMatchObject({ terminalHandle: handle })
      expect(pane.writes[0]).toContain('Check status')
    } else {
      await expect(sent).rejects.toMatchObject({ failure: { error: 'Session busy' } })
      expect(pane.writes).toEqual([])
    }
  } finally {
    await pane.exit()
  }
})
