import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type FakeChild = EventEmitter & { stdout: PassThrough; stderr: PassThrough; killed: boolean }

const device = vi.hoisted(() => ({
  host: { changeCount: 1, text: 'host' },
  hostReads: 0,
  simulatorText: 'simulator',
  simulatorReads: 0,
  simulatorReadGate: Promise.resolve(),
  children: new Array<FakeChild>()
}))

vi.mock('@orca/process-host', () => ({
  runProcess: async (spec: { program: string }) => {
    if (spec.program === '/usr/bin/osascript') {
      device.hostReads += 1
      return {
        code: 0,
        stdout: JSON.stringify(device.host),
        timedOut: false,
        stdoutTruncated: false
      }
    }
    device.simulatorReads += 1
    const text = device.simulatorText
    await device.simulatorReadGate
    return { code: 0, stdout: text, stdoutTruncated: false }
  },
  spawnProcess: () => {
    const child: FakeChild = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      killed: false
    })
    device.children.push(Object.assign(child, { kill: () => (child.killed = true) }))
    return child
  }
}))

const { setSimulatorHostClipboard, stopSimulatorClipboardWatches, watchSimulatorClipboard } =
  await import('./simulator-host-clipboard')

let enabled = true
const written: string[] = []
const decisions: boolean[] = []
setSimulatorHostClipboard({
  enabled: () => enabled,
  write: async (text, shouldWrite) => {
    const write = await shouldWrite()
    if (write) {
      written.push(text)
      device.host = { changeCount: device.host.changeCount + 1, text }
    }
    decisions.push(write)
  }
})

const copyInSimulator = (text: string, watcher = device.children.at(-1)): void => {
  device.simulatorText = text
  watcher?.stdout.write('com.apple.pasteboard.notify.changed\n')
}

// Holds the first copy's simulator read open while the second copy's change arrives.
async function copyTwiceWhileFirstIsRead(): Promise<() => void> {
  let finishFirstRead = (): void => {}
  device.simulatorReadGate = new Promise((resolve) => (finishFirstRead = resolve))
  copyInSimulator('first')
  await vi.waitFor(() => expect(device.simulatorReads).toBe(1))
  const hostReadsBefore = device.hostReads
  copyInSimulator('second')
  await vi.waitFor(() => expect(device.hostReads).toBe(hostReadsBefore + 1))
  device.simulatorReadGate = Promise.resolve()
  return finishFirstRead
}

describe('watchSimulatorClipboard', () => {
  beforeEach(() => {
    stopSimulatorClipboardWatches()
    written.length = 0
    decisions.length = 0
    enabled = true
    device.host = { changeCount: 1, text: 'host' }
    device.hostReads = 0
    device.simulatorReads = 0
    device.simulatorReadGate = Promise.resolve()
  })

  it('keeps a host copy made after a simulator copy that waited for an earlier read', async () => {
    const release = watchSimulatorClipboard('UDID')
    const finishFirstRead = await copyTwiceWhileFirstIsRead()
    device.host = { changeCount: 2, text: 'newer host copy' }
    finishFirstRead()

    await vi.waitFor(() => expect(decisions).toEqual([false, false]))
    expect(written).toEqual([])
    release()
  })

  it('syncs a simulator copy made while the previous one was being written', async () => {
    const release = watchSimulatorClipboard('UDID')
    const finishFirstRead = await copyTwiceWhileFirstIsRead()
    finishFirstRead()

    await vi.waitFor(() => expect(written).toEqual(['first', 'second']))
    release()
  })

  it('stays off after sync is turned off and on, until a pane opens the simulator again', async () => {
    const oldPaneRelease = watchSimulatorClipboard('UDID')
    const oldWatcher = device.children.at(-1)
    enabled = false
    stopSimulatorClipboardWatches()
    enabled = true
    expect(oldWatcher?.killed).toBe(true)
    const delivered = new Promise((resolve) => oldWatcher?.stdout.once('data', resolve))
    copyInSimulator('ignored', oldWatcher)
    await delivered
    expect(device.hostReads).toBe(0)

    const newPaneRelease = watchSimulatorClipboard('UDID')
    const newWatcher = device.children.at(-1)
    oldPaneRelease()
    const watchersBefore = device.children.length
    const otherViewerRelease = watchSimulatorClipboard('UDID')
    expect(device.children.length).toBe(watchersBefore)
    copyInSimulator('synced', newWatcher)
    await vi.waitFor(() => expect(written).toEqual(['synced']))

    otherViewerRelease()
    newPaneRelease()
    expect(newWatcher?.killed).toBe(true)
  })
})
