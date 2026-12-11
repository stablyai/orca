import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { stopStructuredAgentChats } from '../../../../runtime/agent-session/lifecycle/structured-agent-chat-stop'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { setStructuredAgentSessionHost } from '../structured-agent-session-registry'
import { HOST_TEST_THREAD as THREAD } from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'

it('records why the runtime stopped a working provider process', async () => {
  const provider = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore'
  })
  const exited = once(provider, 'exit')
  const info = vi.spyOn(console, 'info')
  try {
    await once(provider, 'spawn')
    const pid = provider.pid
    if (pid === undefined) {
      throw new Error('Provider did not start')
    }
    const rig = await createQueuedMessageTestRig({
      acquiredProcess: { pid, processStartTimeMs: null },
      wrapAdapter: (adapter) => ({
        ...adapter,
        closeSession: async () => {
          provider.kill()
          await exited
          return true
        }
      })
    })
    try {
      setStructuredAgentSessionHost(rig.host)
      const working = await rig.workingSend()
      await rig.settleAccepted(working, 'working')
      await rig.journal().appendItem(
        { provider: 'codex', threadId: THREAD, turnId: 'working', ordinal: 0 },
        {
          kind: 'turn',
          turnId: 'working',
          userItemId: agentJournalSubmissionKey(working),
          state: 'running'
        },
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await stopStructuredAgentChats('codex', 'Codex')
      expect(info).toHaveBeenCalledWith(
        '[agent-session] provider-exit: agent process ended by Orca',
        expect.objectContaining({
          duringStartup: false,
          closeCause: 'evict',
          closeReason: 'managed-agent-stop'
        })
      )
    } finally {
      setStructuredAgentSessionHost(null)
      await rig.dispose()
    }
  } finally {
    info.mockRestore()
    provider.kill()
    await exited
  }
})
