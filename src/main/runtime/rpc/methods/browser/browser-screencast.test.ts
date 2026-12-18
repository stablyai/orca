import { describe, expect, it, vi } from 'vitest'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from '../../callers/rpc-caller-identity'
import type { RpcContext } from '../../core'
import { Screencast } from '../../../../../shared/rpc-contract/browser/browser-screencast-params'
import { BROWSER_SCREENCAST_METHODS } from './browser-screencast'

const screencast = BROWSER_SCREENCAST_METHODS.find(
  (method) => method.name === 'browser.screencast'
)!

async function agentFlagFor(caller: RpcCallerIdentity): Promise<boolean | undefined> {
  const browserScreencast = vi.fn(async (_params: unknown, _options: { agent?: boolean }) => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
  const context = { runtime: { browserScreencast }, caller } as unknown as RpcContext
  await screencast.handler(Screencast.parse({ format: 'jpeg' }), context, () => {})
  return browserScreencast.mock.calls[0]?.[1].agent
}

describe('browser.screencast', () => {
  // Its frames are withheld from an agent while a filled saved password blocks the page.
  it("tells the runtime when the viewer is an agent's CLI", async () => {
    expect(await agentFlagFor(LOCAL_CLI_RPC_CALLER)).toBe(true)
    expect(await agentFlagFor({ kind: 'paired-device', deviceId: 'dev_1', agent: true })).toBe(true)
    expect(await agentFlagFor({ kind: 'paired-device', deviceId: 'dev_1' })).toBe(false)
    expect(await agentFlagFor(DESKTOP_RPC_CALLER)).toBe(false)
  })
})
