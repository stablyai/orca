import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as agyCredentials from '../antigravity/agy-credential-presence'
import { probeAvatarGenerationCapability } from './avatar-generation-capability'

const installed = new Set<string>()
const spawned: string[] = []

vi.mock('../text-generation/execution/source-control-agent-launch', () => ({
  findSourceControlAgentBinary: async (input: { binary: string }) =>
    installed.has(input.binary) ? `/bin/${input.binary}` : null,
  spawnSourceControlAgent: (input: { binary: string; args: string[] }) => {
    spawned.push(input.binary)
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() })
    queueMicrotask(() => {
      if (input.args[0] === 'features') {
        child.stdout.emit('data', Buffer.from('image_generation  stable  true\n'))
      }
      child.emit('close', 0)
    })
    return child
  }
}))

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('probeAvatarGenerationCapability', () => {
  it('spawns only found agents, by absolute path', async () => {
    installed.clear()
    installed.add('codex')
    spawned.length = 0

    const capability = await probeAvatarGenerationCapability(async () => ({}))

    expect(capability.agents).toEqual([{ agent: 'codex', status: 'ready' }])
    expect(spawned).toEqual(['/bin/codex', '/bin/codex'])
  })

  it('answers for every agent when the Antigravity sign-in check never finishes', async () => {
    for (const binary of ['codex', 'grok', 'agy']) {
      installed.add(binary)
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const check = vi
      .spyOn(agyCredentials, 'agyCredentialPresence')
      .mockReturnValue(new Promise(() => {}))
    const home = join(tmpdir(), 'orca-no-such-home')

    const capability = probeAvatarGenerationCapability(async () => ({
      HOME: home,
      USERPROFILE: home,
      XAI_API_KEY: 'example'
    }))
    await vi.waitFor(() => expect(check).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(3_000)

    expect((await capability).agents).toEqual([
      { agent: 'codex', status: 'ready' },
      { agent: 'grok', status: 'ready' },
      { agent: 'antigravity', status: 'ready' }
    ])
    expect(vi.getTimerCount()).toBe(0)
  })
})
