import { beforeEach, describe, expect, it, vi } from 'vitest'

const readTerminalPsMock = vi.hoisted(() => vi.fn())
vi.mock('./terminal-process-rows', () => ({ readTerminalPs: readTerminalPsMock }))

import { collectDescendantRows } from './pty-descendant-termination'
import {
  excludeCodexManagedDaemons,
  isCodexManagedDaemonCommand
} from './pty-shell-job-preservation'

const row = (pid: number, ppid: number, pgid: number, tpgid: number) => ({
  pid,
  ppid,
  pgid,
  tpgid,
  startedAt: 'Mon Jul 13 12:54:47 2026'
})

beforeEach(() => readTerminalPsMock.mockReset())

describe('isCodexManagedDaemonCommand', () => {
  it.each([
    'codex app-server --listen unix:// --managed-daemon',
    '/Users/a b/Library/Application Support/orca/home/packages/app-server-daemon/releases/1/bin/codex app-server --listen unix:// --analytics-default-enabled -c features.x=false --managed-daemon',
    '/opt/codex app-server daemon pid-update-loop --restore-release 0.179.0'
  ])('spares %s', (command) => {
    expect(isCodexManagedDaemonCommand(command)).toBe(true)
  })

  it.each([
    'codex',
    'codex --no-daemon',
    'codex app-server',
    'codex app-server --listen stdio://',
    'codex app-server --listen unix://',
    'codex app-server --managed-daemon-other',
    'codex app-server daemon start',
    'codex exec app-server --managed-daemon',
    '/opt/not-codex app-server --managed-daemon',
    '/bin/sh -c /opt/codex app-server --managed-daemon',
    '/usr/bin/node /opt/codex app-server --managed-daemon'
  ])('still ends %s', (command) => {
    expect(isCodexManagedDaemonCommand(command)).toBe(false)
  })
})

describe('excludeCodexManagedDaemons', () => {
  // Shell 10, Codex 20, daemon 30 (tool 31 in its own session, 32), updater 40, detached stdio server 50 (tool 51).
  const snapshot = collectDescendantRows(10, [
    row(10, 1, 10, 20),
    row(20, 10, 20, 20),
    row(30, 20, 30, -1),
    row(31, 30, 31, -1),
    row(32, 31, 31, -1),
    row(40, 20, 40, -1),
    row(50, 20, 50, -1),
    row(51, 50, 50, -1)
  ])

  it('leaves out only the managed daemon tree and its updater', async () => {
    readTerminalPsMock.mockResolvedValue(
      [
        '   30 codex app-server --listen unix:// --managed-daemon',
        '   31 bash -c build',
        '   40 codex app-server daemon pid-update-loop',
        '   50 codex app-server --listen stdio://'
      ].join('\n')
    )
    const owned = await excludeCodexManagedDaemons(snapshot)
    expect(owned.descendants.map(({ pid }) => pid)).toEqual([20, 50, 51])
    expect(readTerminalPsMock.mock.calls[0][0].at(-1)).toBe('30,40,50,31')
  })

  it('still ends everything when the commands cannot be read', async () => {
    readTerminalPsMock.mockResolvedValue(null)
    expect(await excludeCodexManagedDaemons(snapshot)).toBe(snapshot)
  })
})
