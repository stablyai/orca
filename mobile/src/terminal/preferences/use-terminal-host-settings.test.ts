import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it } from 'vitest'
import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { mountFixture } from '../../test-support/mount-fixture'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { useTerminalHostSettings } from './use-terminal-host-settings'

it('keeps the newest settings when an earlier read answers last', async () => {
  const replies: ((reply: RpcResponse) => void)[] = []
  let emit: (event: unknown) => void = () => {}
  const client = mountFixture<RpcClient>({
    sendRequest: () => new Promise<RpcResponse>((resolve) => replies.push(resolve)),
    subscribe: (_method: string, _params: unknown, onData: (event: unknown) => void) => {
      emit = onData
      return () => {}
    },
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1_000,
    getGeneration: () => 1,
    onStateChange: () => () => {}
  })
  const connection = mountFixture<MobileSessionGroups['connection']>({
    client,
    connState: 'connected'
  })
  let scrollOnUserInput: boolean | undefined
  function Harness() {
    scrollOnUserInput = useTerminalHostSettings({ connection }).terminalScrollOnUserInput
    return null
  }
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(createElement(Harness))
  })
  const answer = (index: number, terminalScrollOnUserInput: boolean) =>
    act(async () => {
      replies[index]!({ ok: true, id: '1', result: { settings: { terminalScrollOnUserInput } } })
    })
  try {
    act(() => emit({ type: 'settingsChanged', keys: ['terminalScrollOnUserInput'] }))
    expect(replies).toHaveLength(2)
    await answer(1, false)
    expect(scrollOnUserInput).toBe(false)
    await answer(0, true)
    expect(scrollOnUserInput).toBe(false)
  } finally {
    act(() => renderer.unmount())
  }
})
