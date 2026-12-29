import { rmSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import {
  createRuntime,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { isAgentTerminal } from './agent-command'

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

type Terminal = Parameters<typeof createRuntime>[1] & { title: string }

async function runsAgent({ title, ...options }: Terminal): Promise<boolean> {
  const { runtime } = await createRuntime(null, { size: { cols: 100, rows: 30 }, ...options })
  runtime.parts.ingestion.onPtyData(PTY_ID, `$ \x1b]0;${title}\x07`, 1)
  await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
  return isAgentTerminal(runtime, { paneKey: PANE_KEY, terminalHandle: TERMINAL_HANDLE })
}

const COMMAND = 'orca  orchestration worker-start --task t1 --agent'

it.each([
  { title: `C:\\WINDOWS\\system32\\cmd.exe - ${COMMAND} claude`, foregroundProcess: 'cmd.exe' },
  { title: `C:\\WINDOWS\\system32\\cmd.exe - ${COMMAND} codex`, foregroundProcess: 'node.exe' },
  { title: `C:\\WINDOWS\\system32\\cmd.exe - ${COMMAND} claude`, foregroundProcess: 'orca.exe' },
  { title: `${COMMAND} claude`, foregroundProcess: 'zsh' },
  { title: '\u2733 Fix the login bug', foregroundProcess: 'cmd.exe' }
])('takes no agent from a shell’s title ($title, $foregroundProcess)', async (terminal) => {
  expect(await runsAgent({ ...terminal, launchAgent: null })).toBe(false)
})

it('knows an agent Orca launched or whose hooks reported it, until it exits', async () => {
  const title = 'repo'
  expect(await runsAgent({ title, launchAgent: 'codex' })).toBe(true)
  const reported = async () => 'live' as const
  expect(await runsAgent({ title, launchAgent: null, checkHookAgentPresence: reported })).toBe(true)
  const exited = async () => 'exited' as const
  expect(await runsAgent({ title, launchAgent: 'claude', checkHookAgentPresence: exited })).toBe(
    false
  )
})
