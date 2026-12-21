import { describe, expect, it } from 'vitest'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { terminalHostSettingsRead } from './terminal-host-settings'

function readScrollOnUserInput(settings: unknown): boolean | undefined {
  const reply: RpcResponse = { id: 'rpc-1', ok: true, result: { settings } }
  const read = terminalHostSettingsRead.interpret(reply)
  return read.accepted ? read.value.scrollOnUserInput : undefined
}

describe('terminal host settings reader maps desktop scroll-on-input', () => {
  it('follows the desktop terminalScrollOnUserInput value', () => {
    expect(readScrollOnUserInput({ terminalScrollOnUserInput: false })).toBe(false)
    expect(readScrollOnUserInput({ terminalScrollOnUserInput: true })).toBe(true)
  })

  it('defaults to on when an older host omits or garbles the setting', () => {
    expect(readScrollOnUserInput({})).toBe(true)
    expect(readScrollOnUserInput(undefined)).toBe(true)
    expect(readScrollOnUserInput({ terminalScrollOnUserInput: 'false' })).toBe(true)
  })
})
