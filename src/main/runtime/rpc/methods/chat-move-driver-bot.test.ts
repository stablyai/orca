import { beforeEach, expect, it, vi } from 'vitest'
import type { ChatMoveStep } from '#shared/rpc-contract/chat-move/chat-move-start'
import type { RpcContext } from '../core'
import { moveBotChats } from './chat-move-driver'

const mocks = vi.hoisted(() => ({
  there: vi.fn(),
  options: { permissionMode: 'bypassPermissions' }
}))
vi.mock('./chat-move-check', () => ({
  checkBothHosts: async () => ({
    source: { installationId: 'here', agent: 'claude', name: null },
    target: {
      installationId: 'there',
      project: null,
      held: [],
      repoId: null,
      options: mocks.options
    }
  })
}))
vi.mock('./chat-move-transfer', () => ({
  transferStep: async () => ({}),
  withChatTransfer: async (
    _local: unknown,
    { copy }: { copy: number },
    _route: unknown,
    _signal: unknown,
    commit: (packed: object) => Promise<unknown>
  ) => commit({ proof: `copy-${copy}`, file: { id: `file-${copy}` } })
}))
vi.mock('./chat-move-remote', () => ({
  readMove: async (_id: string, _method: string, step: ChatMoveStep) => mocks.there(step),
  withRemoteHost: async () => {}
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked steps read nothing of it
const ctx = {} as RpcContext
const move = { from: null, to: 'mini', sourceLabel: 'MacBook', targetLabel: 'Mac mini' }
const ids = { local: 'here', remote: 'there' }

/** What the other computer kept of each chat, by its number. */
let kept: Record<string, number | undefined>
let asked: string[]
beforeEach(() => {
  kept = {}
  asked = []
  mocks.there.mockImplementation(async (step: ChatMoveStep) => {
    if (step.action === 'create') {
      kept[step.sessionId] = step.copy
    }
    return { identity: step, answer: step.action === 'create' ? 'absent' : 'arrived' }
  })
})

function here(lock: (sessionId: string, proof: string) => 'locked' | 'changed' | 'mail') {
  return async (_ctx: RpcContext, step: ChatMoveStep) => {
    asked.push(`${step.action} ${step.sessionId}`)
    if (step.action === 'lock') {
      const state = lock(step.sessionId, step.proof)
      return state === 'locked' ? { state } : { reason: state }
    }
    return step.action === 'stop' ? { state: 'stopped' as const } : { state: 'ended' as const }
  }
}

// Each would leave something somebody wrote behind on the old computer, or lock it there for ever.
it('takes along what was written and started while the bot went on working', async () => {
  const moved = await moveBotChats(
    ctx,
    { ...move, botMove: 'move', sessionIds: ['home', 'larks'] },
    ids,
    new AbortController().signal,
    here((sessionId, proof) => (sessionId === 'home' && proof === 'copy-1' ? 'changed' : 'locked')),
    async () => ['home', 'larks', 'new']
  )
  expect(moved.stopped).toBeUndefined()
  expect(kept).toEqual({ larks: 2, new: 3, home: 4 })
  expect(asked.filter((step) => step.startsWith('lock'))).toEqual([
    'lock home',
    'lock home',
    'lock larks',
    'lock new'
  ])
})

it('stops for a chat that was deleted meanwhile, before it locks any', async () => {
  const moved = await moveBotChats(
    ctx,
    { ...move, botMove: 'move', sessionIds: ['home', 'larks'] },
    ids,
    new AbortController().signal,
    here(() => 'locked'),
    async () => ['home']
  )
  expect(moved).toEqual({ stopped: 'changed', sessionId: 'larks' })
  expect(asked).toEqual([])
})

it('stops at the first chat that can not be locked, and lets go of every stop', async () => {
  const local = here((sessionId) => (sessionId === 'larks' ? 'mail' : 'locked'))
  const moved = await moveBotChats(
    ctx,
    { ...move, botMove: 'move', sessionIds: ['home', 'larks', 'third'] },
    ids,
    new AbortController().signal,
    local,
    async () => ['home', 'larks', 'third']
  )
  expect(moved).toMatchObject({ stopped: 'mail', sessionId: 'larks' })
  // The stop of both is over: one goes on, the locked one waits for the answer.
  expect(asked.slice(-2)).toEqual(['end home', 'end larks'])
})

// Else the new computer gives back a permission that was taken away during the first copy.
it('sends a chat along with the settings it has once it is stopped', async () => {
  const settings: unknown[] = []
  mocks.there.mockImplementation(async (step: ChatMoveStep) => {
    if (step.action === 'create') {
      settings.push([step.copy, step.options])
    }
    return { identity: step, answer: 'absent' }
  })
  await moveBotChats(
    ctx,
    { ...move, botMove: 'move', sessionIds: ['home'] },
    ids,
    new AbortController().signal,
    here(() => 'locked'),
    async () => {
      mocks.options = { permissionMode: 'default' }
      return ['home']
    }
  )
  // The same copy, whose bytes are there already.
  expect(settings).toEqual([
    [1, { permissionMode: 'bypassPermissions' }],
    [1, { permissionMode: 'default' }]
  ])
})
