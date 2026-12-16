import { describe, expect, it } from 'vitest'
import { CustomAcpAgentNameSaves } from './custom-acp-agent-name-saves'

function rig() {
  const requests: { name: string; resolve: () => void; reject: (error: Error) => void }[] = []
  const shown: (string | null)[] = []
  const restored: string[] = []
  const saves = new CustomAcpAgentNameSaves({
    save: (name) =>
      new Promise<void>((resolve, reject) => requests.push({ name, resolve, reject })),
    show: (name) => shown.push(name),
    restore: (name) => restored.push(name),
    failed: () => {}
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  return { saves, requests, shown, restored, settle }
}

describe('CustomAcpAgentNameSaves', () => {
  it('keeps the newest save pending when an older one with the same name settles (B, C, B)', async () => {
    const { saves, requests, shown, settle } = rig()
    saves.commit('B', 'A')
    saves.commit('C', 'A')
    saves.commit('B', 'A')
    expect(requests.map((request) => request.name)).toEqual(['B', 'C', 'B'])
    requests[0].resolve()
    requests[1].resolve()
    await settle()
    // The third save is still the one in flight, so its name stays shown.
    expect(shown.at(-1)).toBe('B')
    requests[2].resolve()
    await settle()
    expect(shown.at(-1)).toBeNull()
  })

  it('shows the submitted name until its save settles', async () => {
    const { saves, requests, shown, settle } = rig()
    saves.commit('B', 'A')
    expect(shown).toEqual(['B'])
    requests[0].resolve()
    await settle()
    expect(shown).toEqual(['B', null])
  })

  it('restores the text after a failure when the user retyped the name in flight', async () => {
    const { saves, requests, restored, settle } = rig()
    saves.commit('B', 'A')
    saves.edited()
    saves.commit('B', 'A')
    expect(requests).toHaveLength(1)
    requests[0].reject(new Error('disk full'))
    await settle()
    expect(restored).toEqual(['B'])
  })

  it('leaves newer typing alone when an older save fails', async () => {
    const { saves, requests, restored, settle } = rig()
    saves.commit('B', 'A')
    saves.edited()
    requests[0].reject(new Error('disk full'))
    await settle()
    expect(restored).toEqual([])
  })
})
