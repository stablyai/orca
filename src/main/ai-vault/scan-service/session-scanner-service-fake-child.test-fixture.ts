import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'

export class FakeChild extends EventEmitter {
  readonly sent: unknown[] = []
  readonly stderr = Object.assign(new EventEmitter(), { setEncoding: () => undefined })
  killed = false

  send(message: unknown, callback?: (error: Error | null) => void): boolean {
    this.sent.push(message)
    callback?.(null)
    return true
  }

  kill(): boolean {
    this.killed = true
    return true
  }

  unref(): this {
    return this
  }
}

export function fakeProcess(child: FakeChild): ChildProcess {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stand-in implements the ChildProcess subset read by AiVaultScannerServiceClient.
  return child as unknown as ChildProcess
}
