// A video save whose reply is lost may still reach the gallery, so it must not come back as a plain
// failure the preview offers to retry. Runs the real page client, bridge host and hook.
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import { captureBridgeError } from '../../mobile-web-shell/bridge/protocol/bridge-error-capture'
import {
  createFakeBridgePortPair,
  disposeBridgePortPair
} from '../../mobile-web-shell/bridge/test-support/bridge-port-pair-test-harness'
import { BridgeHostDisposedError } from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import { clientFrame } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { RpcClientProvider } from '../../transport/connection/client-context.web'
import type { FileSharer } from './file-sharer-contract'
import { useFileSharer } from './file-sharer.web'

type BridgePair = ReturnType<typeof createFakeBridgePortPair>

let sharer: FileSharer | null = null
let renderer: ReactTestRenderer | null = null

function Harness() {
  sharer = useFileSharer()
  return null
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  sharer = null
})

/** Starts a save the phone leaves running, ends it with `end`, and returns the page's error. */
async function failedSave(
  end: (pair: BridgePair, failOnPhone: (error: Error) => void) => void
): Promise<unknown> {
  let failOnPhone = (_error: Error) => {}
  const pair = createFakeBridgePortPair({
    serveNativeVerb: () =>
      new Promise((_resolve, reject) => {
        failOnPhone = reject
      })
  })
  try {
    await pair.flush()
    await act(async () => {
      renderer = create(
        <RpcClientProvider client={pair.client}>
          <Harness />
        </RpcClientProvider>
      )
    })
    const outcome = sharer!.saveVideo!({ worktreeId: 'wt-1', relativePath: 'a.mp4' }).then(
      () => 'saved',
      (error: unknown) => error
    )
    await pair.flush()
    end(pair, failOnPhone)
    return await outcome
  } finally {
    await disposeBridgePortPair(pair)
  }
}

it('says to check the gallery when the shell drops a save it had started', async () => {
  expect(await failedSave((pair) => pair.host.dispose())).toMatchObject({
    name: 'FileShareRefusedError',
    message: 'Couldn’t confirm the save. Check your gallery before saving again.'
  })
})

it('keeps a save that never started retryable', async () => {
  // What the host sends for a request still waiting on its connection: the same error, unmarked.
  const dropWaiting = (pair: BridgePair) => {
    const save = pair
      .readToShell()
      .find((frame) => frame.type === 'request' && frame.method === 'native.video.save')
    if (save?.type !== 'request') {
      throw new Error('the page sent no save')
    }
    const error = captureBridgeError(new BridgeHostDisposedError())
    pair.receiveFromShell(clientFrame({ type: 'error', id: save.id, error }))
  }
  expect(await failedSave(dropWaiting)).toMatchObject({
    name: 'NativeVerbError',
    reason: 'bridge_host_disposed'
  })
})

it('keeps a failed download retryable', async () => {
  const failDownload = (_pair: BridgePair, failOnPhone: (error: Error) => void) =>
    failOnPhone(new Error('the download failed'))
  expect(await failedSave(failDownload)).toMatchObject({
    name: 'NativeVerbError',
    reason: 'native_verb_failed'
  })
})
