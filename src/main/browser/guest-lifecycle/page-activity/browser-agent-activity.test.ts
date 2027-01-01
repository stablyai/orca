import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn() },
  ipcMain: { on: vi.fn() }
}))

import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { BrowserAgentActivity } from './browser-agent-activity'

const CLI = { kind: 'local-cli' } as const

/** A page with a renderer that records the activity events sent to it. */
function activity() {
  const changed: string[] = []
  const sent: unknown[] = []
  const renderer = { isDestroyed: () => false, send: (...args: unknown[]) => void sent.push(args) }
  const subject = new BrowserAgentActivity({
    pageIdForGuest: () => null,
    rendererForPage: () => renderer as never,
    worktreeForPage: () => 'w1',
    onPageActiveChanged: (pageId) => void changed.push(pageId)
  })
  return { subject, changed, sent }
}

it('marks a page agent-driven for an agent CLI command', () => {
  const { subject, changed, sent } = activity()
  const lease = runWithActiveRpcCaller(CLI, () => subject.beginCommand('page-1'))
  expect(lease.agent).toBe(true)
  expect(subject.isActive('page-1')).toBe(true)
  expect(changed).toEqual(['page-1'])
  expect(sent).toHaveLength(1)
  subject.end('page-1')
})

it('never marks a page when a plugin opens or switches to it', () => {
  const { subject, changed, sent } = activity()
  const lease = runWithActiveRpcCaller(
    CLI,
    () => subject.beginCommand('page-1'),
    undefined,
    undefined,
    false,
    undefined,
    true
  )
  expect(lease.agent).toBe(false)
  expect(subject.isActive('page-1')).toBe(false)
  expect(changed).toEqual([])
  expect(sent).toEqual([])
  lease.end()
})
