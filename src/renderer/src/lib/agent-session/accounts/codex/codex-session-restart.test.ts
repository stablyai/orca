// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import * as processInspection from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { markLiveCodexSessionsForRestart } from './codex-session-restart'

// A wrong launch account blocks typing in a terminal that already runs on the selected one.
const FIRST = 'remote:server@@term-1'
const SECOND = 'remote:server@@term-2'
let scansMayEnd = Promise.withResolvers<void>()

function openTerminals(...ptyIds: string[]): void {
  useAppStore.setState({
    tabsByWorktree: {
      wt: ptyIds.map((ptyId, sortOrder) => ({
        id: `tab-${ptyId}`,
        ptyId,
        worktreeId: 'wt',
        title: 'Codex',
        customTitle: null,
        color: null,
        sortOrder,
        createdAt: 1
      }))
    },
    ptyIdsByTabId: Object.fromEntries(ptyIds.map((ptyId) => [`tab-${ptyId}`, [ptyId]]))
  })
}

function switchAccount(
  from: string | null,
  to: string | null,
  owner: RuntimeClientTarget = { kind: 'environment', environmentId: 'server' }
): Promise<void> {
  return markLiveCodexSessionsForRestart({
    previousAccountId: from,
    previousAccountLabel: from ?? 'System default',
    nextAccountId: to,
    nextAccountLabel: to ?? 'System default',
    owner
  })
}

async function settle(...switches: Promise<void>[]): Promise<void> {
  scansMayEnd.resolve()
  await Promise.all(switches)
  scansMayEnd = Promise.withResolvers<void>()
}

function shown(ptyId: string): string | undefined {
  const notice = useAppStore.getState().codexRestartNoticeByPtyId[ptyId]
  return notice && `${notice.previousAccountLabel} > ${notice.nextAccountLabel}`
}

beforeEach(() => {
  scansMayEnd = Promise.withResolvers<void>()
  vi.spyOn(processInspection, 'inspectRuntimeTerminalProcess').mockImplementation(async () => {
    await scansMayEnd.promise
    return { foregroundProcess: 'codex', hasChildProcesses: true }
  })
  useAppStore.setState({ codexRestartNoticeByPtyId: {}, pendingPaneAccountRestarts: {} })
  openTerminals(FIRST)
})

afterEach(() => vi.restoreAllMocks())

it('drops the notice when the account is switched back, and names the launch account later', async () => {
  await settle(switchAccount('A', null))
  expect(shown(FIRST)).toBe('A > System default')
  await settle(switchAccount(null, 'A'))
  expect(shown(FIRST)).toBeUndefined()
  await settle(switchAccount('A', 'B'))
  await settle(switchAccount('B', 'C'))
  expect(shown(FIRST)).toBe('A > C')
  await settle(switchAccount('C', 'A'))
  expect(shown(FIRST)).toBeUndefined()
})

it('holds when switches overlap, for a terminal opened between them too', async () => {
  const away = switchAccount('A', 'B')
  openTerminals(FIRST, SECOND)
  const onward = switchAccount('B', 'C')
  const back = switchAccount('C', 'A')
  await settle(away, onward, back)
  expect(shown(FIRST)).toBeUndefined()
  expect(shown(SECOND)).toBe('B > A')

  const local = switchAccount('X', 'Y', { kind: 'local' })
  const again = switchAccount('A', 'B')
  await settle(local, again, switchAccount('B', 'C'))
  expect(shown(FIRST)).toBe('A > C')
  expect(shown(SECOND)).toBe('B > C')
})
