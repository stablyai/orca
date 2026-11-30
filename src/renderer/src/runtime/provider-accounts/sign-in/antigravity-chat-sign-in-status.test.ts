import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const URL = 'https://accounts.google.com/o/oauth2/auth?state=s'
const callMock = vi.hoisted(() => vi.fn())

vi.mock('./runtime-antigravity-accounts-client', () => ({
  callAntigravityChatSignIn: callMock,
  subscribeAntigravityChatSignIn: () => Promise.resolve({ unsubscribe: () => {} })
}))

import {
  observeAntigravityChatSignIn,
  readAntigravityChatSignIn,
  startAntigravityChatSignIn
} from './antigravity-chat-sign-in-status'

const openUrl = vi.fn<() => Promise<void>>()
let seq = 0

async function startWaiting(
  owner: RuntimeClientTarget,
  { hostOpenedBrowser, webClient }: { hostOpenedBrowser?: true; webClient?: true } = {}
) {
  openUrl.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('window', { __ORCA_WEB_CLIENT__: webClient, api: { shell: { openUrl } } })
  const flowId = `flow-${++seq}`
  const flow = { flowId, phase: 'waiting', url: URL, hostOpenedBrowser }
  callMock.mockResolvedValueOnce({
    result: { flowId, status: { revision: seq, auth: 'signedOut', flow } },
    _meta: { runtimeId: 'rt-1' }
  })
  const release = observeAntigravityChatSignIn(owner)
  await startAntigravityChatSignIn(owner, 'signIn')
  const url = readAntigravityChatSignIn(owner).flow?.url
  release()
  return url
}

afterEach(() => vi.unstubAllGlobals())

it('skips shell.openUrl only on local desktop when the host opened the browser', async () => {
  const local: RuntimeClientTarget = { kind: 'local' }
  const remote: RuntimeClientTarget = { kind: 'environment', environmentId: 'paired-mac' }

  expect(await startWaiting(local, { hostOpenedBrowser: true })).toBe(URL)
  expect(openUrl).not.toHaveBeenCalled()

  await startWaiting(local)
  expect(openUrl).toHaveBeenCalledExactlyOnceWith(URL)

  await startWaiting(remote, { hostOpenedBrowser: true })
  expect(openUrl).toHaveBeenCalledExactlyOnceWith(URL)

  await startWaiting(local, { hostOpenedBrowser: true, webClient: true })
  expect(openUrl).toHaveBeenCalledExactlyOnceWith(URL)
})
