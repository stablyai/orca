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

describe('provider relay unclaimed invariant', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-unclaimed-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('marks a relay claimed on first attach and keeps it claimed after detach', async () => {
    const { managed } = fakeManaged()
    const relay = new ProviderRelay({
      relayId: 'r-unclaimed',
      chatKey: 'chat-1',
      managed,
      spoolPath: join(dir, 'r-unclaimed.ndjson'),
      onSettled: () => {},
      onDetached: () => {}
    })

    expect(relay.unclaimed).toBe(true)

    await relay.attach('app-1', { socket: new PassThrough() }, 0)
    expect(relay.unclaimed).toBe(false)

    await relay.detach('app-1')
    expect(relay.unclaimed).toBe(false)

    await relay.dispose()
  })
})
