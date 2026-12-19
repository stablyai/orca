import { describe, expect, it, vi } from 'vitest'
import {
  createFactoryWorkerChatSessions,
  type FactoryHerdrAgent
} from './factory-worker-chat-sessions'

const agent: FactoryHerdrAgent = {
  paneId: 'w1:p2',
  name: 'worker-q-1',
  kind: 'claude',
  status: 'idle',
  sessionId: 'sess-1'
}

function setup() {
  const listed = { agents: [agent] }
  const prompt = vi.fn(async () => {})
  const openTerminal = vi.fn(async () => 'pty-1')
  const sessions = createFactoryWorkerChatSessions({
    listAgents: async () => listed.agents,
    prompt
  })
  const open = (name = 'worker-q-1') =>
    sessions.open({ pluginKey: 'quibo.quibo-factory', name, herdrSession: null }, openTerminal)
  return { sessions, listed, prompt, openTerminal, open }
}

describe('factory worker chat sessions', () => {
  it('attaches with a host-built command and prompts the agent, never the pty', async () => {
    const { sessions, prompt, openTerminal, open } = setup()
    await open()
    expect(openTerminal).toHaveBeenCalledWith({
      command: 'herdr agent attach w1:p2',
      title: 'worker-q-1'
    })
    await expect(sessions.send('pty-1', 'go\r', true)).resolves.toEqual({ ok: true })
    expect(prompt).toHaveBeenCalledWith(null, 'w1:p2', 'go')
  })

  it('refuses a pane it did not open, and a plugin without the grant', async () => {
    const { sessions, prompt, open } = setup()
    await open()
    expect((await sessions.send('pty-other', 'go', true)).ok).toBe(false)
    expect((await sessions.send('pty-1', 'go', false)).ok).toBe(false)
    expect(prompt).not.toHaveBeenCalled()
  })

  it.each([
    ['exited', []],
    ['replaced', [{ ...agent, sessionId: 'sess-2' }]],
    ['renamed', [{ ...agent, name: 'worker-q-2' }]],
    ['at a permission dialog', [{ ...agent, status: 'blocked' }]],
    ['in an unknown state', [{ ...agent, status: 'unknown' }]]
  ])('refuses when the agent is %s', async (_label, agents) => {
    const { sessions, listed, prompt, open } = setup()
    await open()
    listed.agents = agents
    expect((await sessions.send('pty-1', 'go', true)).ok).toBe(false)
    expect(prompt).not.toHaveBeenCalled()
  })

  it('opens nothing for a name outside the factory, or an unsafe pane or session id', async () => {
    const { sessions, listed, openTerminal, open } = setup()
    listed.agents = [
      { ...agent, name: 'architect' },
      { ...agent, paneId: 'p;rm -rf' }
    ]
    await expect(open('architect')).rejects.toThrow()
    await expect(open()).rejects.toThrow()
    listed.agents = [agent]
    await expect(
      sessions.open({ pluginKey: 'k', name: 'worker-q-1', herdrSession: 'a;b' }, openTerminal)
    ).rejects.toThrow()
    expect(openTerminal).not.toHaveBeenCalled()
  })

  it('keeps the resume id out of the terminal it creates', async () => {
    const { openTerminal, open } = setup()
    await open()
    expect(JSON.stringify(openTerminal.mock.calls)).not.toContain('sess-1')
    expect(createFactoryWorkerChatSessions(undefined as never).list()).toEqual([])
  })
})
