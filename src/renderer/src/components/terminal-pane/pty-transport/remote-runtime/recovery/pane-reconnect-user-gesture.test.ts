import { expect, it } from 'vitest'
import type { PtyTransport } from '../../pty-transport-types'
import { createPaneRecoveryReconnect } from './TerminalPaneRecoveryPortals'

it('marks Reconnect as asked by the user, so it may start an idle-stopped host', () => {
  const calls: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Reconnect only wakes and retries it.
  const transport = {
    wakeForUse: (asked?: boolean) => calls.push(`wake ${asked}`),
    retryRecovery: (asked?: boolean) => calls.push(`retry ${asked}`)
  } as unknown as PtyTransport
  createPaneRecoveryReconnect(() => transport, null)()
  expect(calls).toEqual(['wake true', 'retry true'])
})
