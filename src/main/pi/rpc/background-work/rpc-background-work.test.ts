import { expect, it } from 'vitest'
import { PiRpcBackgroundWork } from './rpc-background-work'
import { PI_BACKGROUND_WORK_STATUS_KEY } from './rpc-background-work-bridge-source'

const statusFrame = (statusText: string) => ({
  type: 'extension_ui_request',
  method: 'setStatus',
  statusKey: PI_BACKGROUND_WORK_STATUS_KEY,
  statusText
})

it('treats a live background-work bridge as holding work until a probe proves idleness', () => {
  const work = new PiRpcBackgroundWork('/tmp/pi-bg-test')
  expect(work.heldWork).toBe(false)

  // A ready bridge that has never been probed must not look idle at quit hand-off.
  expect(work.receive(statusFrame('ready:inst-1'))).toBe(true)
  expect(work.heldWork).toBe(true)

  // Restoring a previously confirmed idle answer clears heldWork; active keeps it held.
  work.restore(statusFrame('answer:inst-1:nonce-1:idle'))
  expect(work.heldWork).toBe(false)
  work.restore(statusFrame('answer:inst-1:nonce-2:active'))
  expect(work.heldWork).toBe(true)

  // Bridge shutdown clears heldWork.
  expect(work.receive(statusFrame('gone'))).toBe(true)
  expect(work.heldWork).toBe(false)

  // Restoring a ready frame on reattach (no prior answer) still holds work.
  const reattached = new PiRpcBackgroundWork('/tmp/pi-bg-test')
  reattached.restore(statusFrame('ready:inst-2'))
  expect(reattached.heldWork).toBe(true)
})
