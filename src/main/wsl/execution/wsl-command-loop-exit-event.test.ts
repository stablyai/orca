import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { startWslCommandLoop, wslCommandLoopMarker } from './wsl-command-loop'

// A wsl.exe stand-in whose 'exit' and 'close' the test emits apart, as a dying child's pipes drain.
type FakeChild = EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  killed: number
  kill(): boolean
}

function fakeChild() {
  const fake: FakeChild = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    killed: 0,
    kill() {
      fake.killed += 1
      return true
    }
  })
  const exit = (code: number): void => {
    fake.exitCode = code
    fake.emit('exit', code, null)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loop uses only the members FakeChild has.
  const child = fake as unknown as ChildProcessWithoutNullStreams
  return { child, fake, exit }
}

function readyLoop() {
  const marker = wslCommandLoopMarker()
  const { child, fake, exit } = fakeChild()
  const loop = startWslCommandLoop(child, marker)
  let notes = 0
  loop.onUnrequestedExit(() => {
    notes += 1
  })
  fake.stdout.write(`${marker} R\n`)
  return { loop, fake, exit, notes: () => notes }
}

describe('WSL command loop: an exit nobody asked for', () => {
  it("is noted at the child's exit, before its pipes close", async () => {
    const { loop, fake, exit, notes } = readyLoop()
    await loop.ready
    const command = loop.run('sleep 5')
    let closed = false
    command.once('close', () => {
      closed = true
    })
    exit(1)
    // The stop is heard before 'close' settles the busy command, so a second command can't start
    // a replacement loop on a fenced transport in between.
    expect(notes()).toBe(1)
    expect(closed).toBe(false)
    // A kill that lands after the exit (a timeout, an abort) does not make it a requested stop.
    loop.kill()
    expect(fake.killed).toBe(0)
    fake.emit('close', 1, null)
    await new Promise((resolve) => setImmediate(resolve))
    expect(closed).toBe(true)
    expect(notes()).toBe(1)
  })

  it('is not noted for a requested stop or a script exit', async () => {
    const killed = readyLoop()
    await killed.loop.ready
    killed.loop.kill()
    killed.exit(1)
    killed.fake.emit('close', 1, null)
    expect(killed.notes()).toBe(0)

    const unsupported = readyLoop()
    unsupported.exit(97)
    unsupported.fake.emit('close', 97, null)
    expect(unsupported.notes()).toBe(0)
  })

  it("is still noted once from 'close' when no 'exit' came", async () => {
    const { fake, notes } = readyLoop()
    fake.emit('close', 1, null)
    expect(notes()).toBe(1)
  })

  it('witnesses the distro runs from its self-test answer until its exit, not its close', async () => {
    const marker = wslCommandLoopMarker()
    const { child, fake, exit } = fakeChild()
    const loop = startWslCommandLoop(child, marker)
    expect(loop.witnessesRunning).toBe(false)
    fake.stdout.write(`${marker} R\n`)
    await loop.ready
    expect(loop.witnessesRunning).toBe(true)
    exit(1)
    expect(loop.witnessesRunning).toBe(false)
  })
})
