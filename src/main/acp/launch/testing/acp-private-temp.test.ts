import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { nativeChatScratchFolderName } from '../../../native-chat/conversation-files/native-chat-scratch-folder'

const relayedRun = (sessionId: string) => ({
  sessionId,
  lastRunPlacement: {
    fence: 3,
    kind: 'relayed',
    relayId: `r-${sessionId}`,
    daemon: { instance: 'daemon-start', pid: 4242, startedAtMs: 1 },
    agent: { hostId: 'local', pid: 4243, processStartTimeMs: 1, spawnToken: 't' }
  }
})
vi.mock('../../../provider-relay/app-provider-relays', () => ({
  providerRelayRunLiveness: async ({ sessionId }: { sessionId: string }) =>
    sessionId === 'kept-chat' ? 'kept' : 'gone'
}))
vi.mock('../../../provider-relay/provider-relay-route', () => ({ providerRelayRoute: () => ({}) }))
vi.mock('../../../runtime/agent-session/records/agent-session-record-store-slot', () => ({
  peekOpenedAgentSessionRecordStore: () => ({
    listRecords: () => [relayedRun('kept-chat'), relayedRun('gone-chat')]
  })
}))

const { acpPrivateTempConnect } = await import('../acp-private-temp')

const tag = (sessionId: string) => nativeChatScratchFolderName(sessionId).slice(0, 12)

describe('ACP private temp folders', () => {
  it('keeps the folder a kept agent still runs in and clears every other earlier run', async () => {
    const data = await mkdtemp(join(tmpdir(), 'acp-temp-'))
    const root = join(data, 'acp-temp', 'antigravity')
    await mkdir(root, { recursive: true })
    for (const name of [
      `${tag('kept-chat')}-0a0b0c0d`,
      `${tag('gone-chat')}-01020304`,
      'run-AbCdEf'
    ]) {
      await mkdir(join(root, name))
    }
    const temp = await acpPrivateTempConnect(
      { spec: { agent: 'antigravity' } as never, dataDirectory: data, connect: vi.fn() },
      () => {},
      'new-chat'
    )
    const made = basename(temp.env.TMPDIR)
    expect(made.startsWith(`${tag('new-chat')}-`)).toBe(true)
    // The data root, or a short /tmp root where a socket path would overflow; both are cleared.
    const left = new Set([...(await readdir(root)), ...(await readdir(dirname(temp.env.TMPDIR)))])
    expect([...left].sort()).toEqual([`${tag('kept-chat')}-0a0b0c0d`, made].sort())
    await rm(temp.env.TMPDIR, { recursive: true, force: true })
    await rm(data, { recursive: true, force: true })
  })
})
