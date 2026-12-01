import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { nativeChatScratchFolderName } from '../../../native-chat/conversation-files/native-chat-scratch-folder'

// The terminal host still runs the kept chat's agent.
vi.mock('../../../provider-relay/provider-relay-running-chats', () => ({
  providerRelayRunningChats: async () => new Set(['kept-chat']),
  providerRelayRunningRelays: async () => new Map([['kept-chat', ['kept-relay']]])
}))

const { acpPrivateTempConnect } = await import('../acp-private-temp')
const { installProviderRelayRoute } = await import('../../../provider-relay/provider-relay-route')
const { KeptProviderRelayUnreachableError } =
  await import('../../../provider-relay/provider-relay-kept-rebind')
const { AgentSessionPreSpawnError } =
  await import('../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors')
// Chats here can be kept (macOS/Linux desktop), so each gets a chat folder.
installProviderRelayRoute({
  current: async () => null,
  all: async () => [],
  appVersion: 'test',
  idleStopMs: () => null
})

const folder = (sessionId: string) => nativeChatScratchFolderName(sessionId).slice(0, 16)

describe('ACP private temp folders', () => {
  it("keeps a chat's folder while its agent runs and empties it only for a fresh spawn", async () => {
    const data = await mkdtemp(join(tmpdir(), 'acp-temp-'))
    const dataRoot = join(data, 'acp-temp', 'antigravity')
    await mkdir(join(dataRoot, folder('kept-chat')), { recursive: true })
    // The kept agent's socket and files stay through the next run's sweep.
    await writeFile(join(dataRoot, folder('kept-chat'), 'agent.sock'), '')
    await writeFile(join(dataRoot, folder('kept-chat'), '.orca-chat'), 'kept-chat')
    for (const name of [folder('deleted-chat'), 'run-AbCdEf', 'ab12cd34ef-0a0b0c']) {
      await mkdir(join(dataRoot, name))
    }
    const connect = vi.fn(() => ({ onExit: vi.fn() }))
    const temp = await acpPrivateTempConnect(
      { spec: { agent: 'antigravity' }, dataDirectory: data, connect },
      () => {},
      'new-chat'
    )
    const root = dirname(temp.env.TMPDIR)
    expect(basename(temp.env.TMPDIR)).toBe(folder('new-chat'))
    // The chat folders' sweep runs beside the launch, which never waits on the daemons' lists.
    await vi.waitFor(async () => {
      const left = new Set([...(await readdir(dataRoot)), ...(await readdir(root))])
      expect([...left].sort()).toEqual([folder('kept-chat')])
    })
    // Its owner adopts the relay its chat runs, replaced whole (no staged file stays behind).
    await vi.waitFor(async () => {
      expect((await readdir(join(dataRoot, folder('kept-chat')))).sort()).toEqual([
        '.orca-chat',
        'agent.sock'
      ])
      expect(await readFile(join(dataRoot, folder('kept-chat'), '.orca-chat'), 'utf8')).toBe(
        'kept-chat\nkept-relay'
      )
    })
    // A fresh spawn of the chat starts in its emptied folder.
    await mkdir(temp.env.TMPDIR, { recursive: true })
    await writeFile(join(temp.env.TMPDIR, 'stale.sock'), '')
    await temp.beforeHostSpawn()
    expect(await readdir(temp.env.TMPDIR)).toEqual(['.orca-chat'])
    await rm(data, { recursive: true, force: true })
    await rm(temp.env.TMPDIR, { recursive: true, force: true })
  })

  it('refuses to empty a live chat folder or fall back to direct spawn after restart before placement', async () => {
    const data = await mkdtemp(join(tmpdir(), 'acp-temp-live-'))
    const connect = vi.fn(() => ({ onExit: vi.fn() }))
    const temp = await acpPrivateTempConnect(
      { spec: { agent: 'antigravity' }, dataDirectory: data, connect },
      () => {},
      'kept-chat'
    )
    await mkdir(temp.env.TMPDIR, { recursive: true })
    await writeFile(join(temp.env.TMPDIR, '.orca-chat'), 'kept-chat')
    await writeFile(join(temp.env.TMPDIR, 'agent.sock'), '')

    // Neither host nor direct spawn may delete the still-live prior process's temp folder.
    await expect(temp.beforeHostSpawn()).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    await expect(temp.beforeDirectSpawn()).rejects.toBeInstanceOf(AgentSessionPreSpawnError)
    expect((await readdir(temp.env.TMPDIR)).sort()).toEqual(['.orca-chat', 'agent.sock'])

    temp.discard()
    await rm(data, { recursive: true, force: true })
    await rm(temp.env.TMPDIR, { recursive: true, force: true })
  })
})
