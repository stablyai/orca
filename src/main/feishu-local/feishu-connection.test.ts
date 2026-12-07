import { expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { FeishuConnection } from './feishu-connection'
import type { FeishuStore } from './feishu-store-ops'

it('does not start pairing when credentials are still required', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: start() only notifies this runtime.
  const runtime = { notifyBotsChanged: () => {} } as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: start() leaves this store untouched.
  const inbox = {} as FeishuStore
  const connection = new FeishuConnection(runtime, inbox, 'scope', {
    account: 'account',
    bot: 'bot',
    profile: null,
    app: 'cli_example',
    owner: null,
    chat: null,
    pairedAt: null,
    dmAllowlist: [],
    awaitingPair: true
  })

  connection.start(null, false)

  expect(connection.startPairing()).toBe(false)
})
