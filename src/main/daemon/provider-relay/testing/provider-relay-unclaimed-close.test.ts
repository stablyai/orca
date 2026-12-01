import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { ProviderRelay } from '../provider-relay'

function fakeManaged() {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  let onExit: (exit: { code: number; signal: null; processless: boolean }) => void = () => {}
  const close = vi.fn(async () => ({ root: 'exited', tree: null }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay reads only these members of the managed process.
  const managed = {
    child: { stdout, stdin, pid: 4242 },
    onExit: (listener: typeof onExit) => {
      onExit = listener
    },
    stderrTail: () => '',
    close
  } as unknown as ManagedProviderProcess
  return {
    managed,
    close,
    exit: () => onExit({ code: 0, signal: null, processless: false })
  }
}

describe('provider relay unclaimed close guard', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-unclaimed-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('closes an unclaimed relay but refuses unclaimed-only close once ever attached', async () => {
    const first = fakeManaged()
    const unclaimedRelay = new ProviderRelay({
      relayId: 'r-unclaimed',
      chatKey: 'chat-1',
      managed: first.managed,
      spoolPath: join(dir, 'r-unclaimed.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await unclaimedRelay.close(undefined, true)
    expect(first.close).toHaveBeenCalledTimes(1)
    await unclaimedRelay.dispose()

    const second = fakeManaged()
    const claimedRelay = new ProviderRelay({
      relayId: 'r-claimed',
      chatKey: 'chat-2',
      managed: second.managed,
      spoolPath: join(dir, 'r-claimed.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })
    await claimedRelay.attach('app-1', { socket: new PassThrough() }, 0)
    await claimedRelay.close(undefined, true)
    expect(second.close).toHaveBeenCalledTimes(0)

    await claimedRelay.detach('app-1')
    await claimedRelay.close(undefined, true)
    expect(second.close).toHaveBeenCalledTimes(0)

    await claimedRelay.close()
    expect(second.close).toHaveBeenCalledTimes(1)
    await claimedRelay.dispose()
  })
})
