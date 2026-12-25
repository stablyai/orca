// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  environment,
  status
} from '@/components/sidebar/worktree-list/listing/host-status-test-fixtures'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { syncBotHostListing, type BotHostListingInput } from '@/lib/bot-host-listing'
import { mascotAvatar, PICKABLE_BOT_MASCOT_IDS } from '../../../../../shared/bot-avatar'

type AvatarReads = {
  reads: string[]
  // What the paired server answers; null while it is away, so the read fails.
  answer: (() => string | null) | null
  verified: boolean
}
const avatars = vi.hoisted((): AvatarReads => ({ reads: [], answer: null, verified: true }))

vi.mock('@/lib/bot-catalog', () => ({
  readBotAvatarUpload: async (bot: { id: string }) => {
    avatars.reads.push(bot.id)
    if (!avatars.answer) {
      throw new Error('runtime_unavailable')
    }
    return { png: avatars.answer(), verified: avatars.verified }
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: () => new Promise(() => {})
}))

import { useBotAvatarLook } from './bot-avatar-image'

const HOST = 'runtime:m4'
const CONNECTED: RuntimeEnvironmentStatus = {
  status: { ...status('runtime'), capabilities: ['bots.mobile.v1'] },
  checkedAt: 1
}
const DISCONNECTED: RuntimeEnvironmentStatus = { status: null, checkedAt: 1 }

function hostIs(entry: RuntimeEnvironmentStatus): void {
  const input: BotHostListingInput = {
    runtimeEnvironments: [environment('m4')],
    folderWorkspaces: [],
    runtimeEnvironmentCatalogHydrated: false,
    runtimeStatusByEnvironmentId: new Map([['m4', entry]])
  }
  act(() => syncBotHostListing(input, false))
}

const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))

let nextBot = 0
function mountSwitchingAvatar(avatar: string) {
  const id = `bot-${++nextBot}`
  const hook = renderHook(({ avatar }) => useBotAvatarLook({ id, hostId: HOST, avatar }), {
    initialProps: { avatar }
  })
  return { id, hook }
}

function mountAvatar(avatar = 'upload:v1', id = `bot-${++nextBot}`) {
  const hook = renderHook(() => useBotAvatarLook({ id, hostId: HOST, avatar }).src)
  return { id, hook }
}

beforeEach(() => {
  avatars.reads = []
  avatars.answer = null
  avatars.verified = true
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
})

afterEach(() => cleanup())

describe('useBotAvatarLook on a paired server', () => {
  it('shows an uploaded picture once its away server comes back', async () => {
    hostIs(CONNECTED)
    hostIs(DISCONNECTED)
    const { hook } = mountAvatar()
    await flush()
    expect(hook.result.current).toBeNull()

    avatars.answer = () => 'UE5H'
    hostIs(CONNECTED)
    await flush()
    expect(hook.result.current).toBe('data:image/png;base64,UE5H')
  })

  it('reads again after a failed read once the server comes back', async () => {
    hostIs(CONNECTED)
    const { hook } = mountAvatar()
    await flush()
    expect(hook.result.current).toBeNull()

    hostIs(DISCONNECTED)
    avatars.answer = () => 'UE5H'
    hostIs(CONNECTED)
    await flush()
    expect(hook.result.current).toBe('data:image/png;base64,UE5H')
  })

  it('keeps a shown picture, without reading it again, when its server comes back', async () => {
    avatars.answer = () => 'UE5H'
    hostIs(CONNECTED)
    const { id, hook } = mountAvatar()
    await flush()
    expect(hook.result.current).toBe('data:image/png;base64,UE5H')

    avatars.answer = null
    hostIs(DISCONNECTED)
    hostIs(CONNECTED)
    await flush()
    expect(hook.result.current).toBe('data:image/png;base64,UE5H')
    expect(avatars.reads.filter((read) => read === id)).toHaveLength(1)
  })

  it('reads an empty answer again when the server comes back', async () => {
    avatars.answer = () => null
    hostIs(CONNECTED)
    const { hook } = mountAvatar()
    await flush()
    expect(hook.result.current).toBeNull()

    avatars.answer = () => 'UE5H'
    hostIs(DISCONNECTED)
    hostIs(CONNECTED)
    await flush()
    expect(hook.result.current).toBe('data:image/png;base64,UE5H')
  })

  it('reads an empty-string answer again when the server comes back, then keeps the picture', async () => {
    avatars.answer = () => ''
    hostIs(CONNECTED)
    const { id, hook } = mountAvatar()
    await flush()
    expect(hook.result.current).toBeNull()
    const sameGeneration = mountAvatar('upload:v1', id)
    await flush()
    expect(sameGeneration.hook.result.current).toBeNull()
    expect(avatars.reads.filter((read) => read === id)).toHaveLength(1)

    avatars.answer = () => 'UE5H'
    hostIs(DISCONNECTED)
    hostIs(CONNECTED)
    await flush()
    expect(hook.result.current).toBe('data:image/png;base64,UE5H')
    expect(avatars.reads.filter((read) => read === id)).toHaveLength(2)

    hostIs(DISCONNECTED)
    hostIs(CONNECTED)
    await flush()
    expect(hook.result.current).toBe('data:image/png;base64,UE5H')
    expect(avatars.reads.filter((read) => read === id)).toHaveLength(2)
  })

  it('shows a loaded picture in a row mounted while its server is away, without a read', async () => {
    avatars.answer = () => 'UE5H'
    hostIs(CONNECTED)
    const first = mountAvatar()
    await flush()
    expect(first.hook.result.current).toBe('data:image/png;base64,UE5H')
    first.hook.unmount()

    avatars.answer = null
    hostIs(DISCONNECTED)
    const again = mountAvatar('upload:v1', first.id)
    await flush()
    expect(again.hook.result.current).toBe('data:image/png;base64,UE5H')
    expect(avatars.reads.filter((read) => read === first.id)).toHaveLength(1)
  })

  it('keeps the last picture while the next version loads, and reads a version again on return', async () => {
    // The version check rejects the working picture when the row first asks for the idle one.
    avatars.answer = () => {
      throw new Error('bot_avatar_changed')
    }
    hostIs(CONNECTED)
    const { id, hook } = mountSwitchingAvatar('upload:idle')
    await flush()
    avatars.answer = () => 'V09SSw=='
    hook.rerender({ avatar: 'upload:working' })
    await flush()
    expect(hook.result.current.src).toBe('data:image/png;base64,V09SSw==')

    avatars.answer = () => 'SURMRQ=='
    hook.rerender({ avatar: 'upload:idle' })
    expect(hook.result.current.src).toBe('data:image/png;base64,V09SSw==')
    await flush()
    expect(hook.result.current.src).toBe('data:image/png;base64,SURMRQ==')
    expect(avatars.reads.filter((read) => read === id)).toHaveLength(3)
  })

  it('marks the held picture so it is never taken as the loading version', async () => {
    avatars.answer = () => 'QQ=='
    hostIs(CONNECTED)
    const { hook } = mountSwitchingAvatar('upload:a')
    await flush()
    expect(hook.result.current).toMatchObject({ src: 'data:image/png;base64,QQ==', held: false })

    avatars.answer = () => 'Qg=='
    hook.rerender({ avatar: 'upload:b' })
    expect(hook.result.current).toMatchObject({ src: 'data:image/png;base64,QQ==', held: true })
    await flush()
    expect(hook.result.current).toMatchObject({ src: 'data:image/png;base64,Qg==', held: false })
  })

  it('holds no picture across a mascot in between', async () => {
    avatars.answer = () => 'QQ=='
    hostIs(CONNECTED)
    const { hook } = mountSwitchingAvatar('upload:a')
    await flush()
    hook.rerender({ avatar: mascotAvatar(PICKABLE_BOT_MASCOT_IDS[0]) })
    await flush()

    avatars.answer = () => 'Qg=='
    hook.rerender({ avatar: 'upload:b' })
    expect(hook.result.current).toMatchObject({ src: null, held: false })
    await flush()
    expect(hook.result.current.src).toBe('data:image/png;base64,Qg==')
  })

  it('drops the held picture when the next version cannot be read, and shows it again on return', async () => {
    avatars.answer = () => 'QQ=='
    hostIs(CONNECTED)
    const { id, hook } = mountSwitchingAvatar('upload:a')
    await flush()

    avatars.answer = null
    hook.rerender({ avatar: 'upload:b' })
    expect(hook.result.current.src).toBe('data:image/png;base64,QQ==')
    await flush()
    expect(hook.result.current).toMatchObject({ src: null, held: false })

    hook.rerender({ avatar: 'upload:a' })
    expect(hook.result.current).toMatchObject({ src: 'data:image/png;base64,QQ==', held: false })
    await flush()
    expect(avatars.reads.filter((read) => read === id)).toHaveLength(2)
  })

  it('renders an unverified older-host picture immediately without permanently poisoning v1 on a v1 -> v2 -> v1 swap', async () => {
    avatars.verified = false
    avatars.answer = () => 'VjI='
    hostIs(CONNECTED)
    const { id, hook } = mountSwitchingAvatar('upload:v1')
    await flush()
    expect(hook.result.current).toMatchObject({ src: 'data:image/png;base64,VjI=', held: false })

    hook.rerender({ avatar: 'upload:v2' })
    await flush()
    expect(hook.result.current).toMatchObject({ src: 'data:image/png;base64,VjI=', held: false })

    avatars.answer = () => 'VjE='
    hook.rerender({ avatar: 'upload:v1' })
    await flush()
    expect(hook.result.current).toMatchObject({ src: 'data:image/png;base64,VjE=', held: false })
    expect(avatars.reads.filter((read) => read === id)).toHaveLength(3)
  })

  it('keeps >64 batched verified avatars cached on a second view and does not drop >64 concurrent unverified reads', async () => {
    avatars.answer = () => 'UE5H'
    hostIs(CONNECTED)

    const verifiedIds = Array.from({ length: 70 }, () => `bot-${++nextBot}`)
    const first = renderHook(() =>
      verifiedIds.map((id) => useBotAvatarLook({ id, hostId: HOST, avatar: 'upload:v1' }).src)
    )
    await flush()
    expect(first.result.current).toEqual(Array(70).fill('data:image/png;base64,UE5H'))

    const readsAfterFirst = avatars.reads.filter((id) => verifiedIds.includes(id)).length
    expect(readsAfterFirst).toBe(70)

    const second = renderHook(() =>
      verifiedIds.map((id) => useBotAvatarLook({ id, hostId: HOST, avatar: 'upload:v1' }).src)
    )
    await flush()
    expect(second.result.current).toEqual(Array(70).fill('data:image/png;base64,UE5H'))
    expect(avatars.reads.filter((id) => verifiedIds.includes(id))).toHaveLength(70)

    avatars.verified = false
    const unverifiedIds = Array.from({ length: 70 }, () => `bot-${++nextBot}`)
    const unverified = renderHook(() =>
      unverifiedIds.map((id) => useBotAvatarLook({ id, hostId: HOST, avatar: 'upload:v1' }).src)
    )
    await flush()
    expect(unverified.result.current).toEqual(Array(70).fill('data:image/png;base64,UE5H'))
  })
})
