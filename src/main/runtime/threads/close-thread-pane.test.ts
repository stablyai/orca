import { describe, expect, it } from 'vitest'
import type { HostProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import { closeThreadPane } from './close-thread-pane'

const thread = {
  workspace: 'repo::/work/a',
  agent: 'claude',
  provider: 'session-1',
  pane: 'tab-1:leaf-1'
}

/** Its host lists no process of the terminal, as for one on another machine. */
async function closing(inspection: HostProcessInspection, current: () => boolean = () => true) {
  let ended = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closing a terminal pane uses only these members.
  const deps = {
    records: {
      getTerminalHandleForPaneKey: () => 'term',
      getPtyRecordForPaneKey: () => ({ ptyId: 'pty-1' })
    },
    queries: { inspectTerminalProcess: async () => inspection },
    ptyHost: { ptyController: { listProcesses: async () => [] } },
    tabClose: {
      closeTerminal: async () => {
        ended = true
        return { handle: 'term', tabId: 'tab-1', ptyKilled: true }
      }
    }
  } as unknown as Parameters<typeof closeThreadPane>[0]
  const result = await closeThreadPane(deps, thread, { current, onlyIfIdle: true })
  return { result, ended }
}

const quiet = { foregroundProcess: 'bash', hasChildProcesses: false }
const agent = { foregroundProcess: 'claude', hasChildProcesses: true }
const left = { result: 'skipped', ended: false }

describe('closing the pane of a done thread', () => {
  it('ends a terminal where nothing runs', async () => {
    await expect(closing(quiet)).resolves.toEqual({ result: 'closed', ended: true })
  })

  it('leaves other work, and an agent it cannot prove to be alone', async () => {
    await expect(closing({ ...agent, foregroundProcess: 'vim' })).resolves.toEqual(left)
    await expect(closing({ ...agent, childProcessEvidence: 'unverifiable' })).resolves.toEqual(left)
    await expect(closing(agent)).resolves.toEqual(left)
  })

  it('stops when the thread moved on while it looked', async () => {
    await expect(closing(quiet, () => false)).resolves.toEqual(left)
  })
})
