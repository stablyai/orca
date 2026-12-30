import { describe, expect, it, vi } from 'vitest'
import type { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { recoverRestoredTerminals } from './reboot-recovery'

vi.mock('../../system/system-boot', () => ({ readSystemBootId: async () => 'new-boot' }))

const LOST = 'tab-lost:11111111-1111-4111-8111-111111111111'
const LIVE = 'tab-live:22222222-2222-4222-8222-222222222222'

describe('recoverRestoredTerminals', () => {
  it('captures rebooted turns, then retires restored rows whose saved terminal is gone', async () => {
    const calls: string[] = []
    const restored = [LOST, LIVE].map((paneKey) => ({
      paneKey,
      connectionId: null,
      worktreeId: 'repo-1::/work/tree'
    }))
    const fakeServer = {
      takeRebootedTurns: () => {
        calls.push('turns')
        return []
      },
      listUnconfirmedRestoredStatuses: () => restored,
      reconcileEndedProcessForPaneKeys: (paneKeys: string[]) => {
        calls.push(`retire ${paneKeys.join(',')}`)
        return paneKeys.length
      }
    }
    const fakeStore = {
      getSettings: () => ({ nativeChatResumeWorkOnRestart: false }),
      getWorkspaceSession: () => ({
        terminalLayoutsByTabId: {
          'tab-lost': { ptyIdsByLeafId: { '11111111-1111-4111-8111-111111111111': 'pty-old' } },
          'tab-live': { ptyIdsByLeafId: { '22222222-2222-4222-8222-222222222222': 'pty-live' } }
        }
      }),
      getRepo: () => ({ connectionId: null }),
      getWorktreeMeta: () => undefined
    }
    const provider = { probePtyLiveness: async (ptyId: string) => ptyId === 'pty-live' }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reboot capture passes the runtime on only when turns exist; there are none
    const runtime = {} as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recovery calls only these three server methods
    const server = fakeServer as unknown as AgentHookServer
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local repo and one saved layout are all the sweep reads
    const store = fakeStore as unknown as Store

    await recoverRestoredTerminals(runtime, store, server, provider)

    expect(calls).toEqual(['turns', `retire ${LOST}`])
  })
})
