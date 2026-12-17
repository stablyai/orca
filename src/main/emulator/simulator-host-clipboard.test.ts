import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type FakeChild = EventEmitter & { stdout: PassThrough; stderr: PassThrough; killed: boolean }

const device = vi.hoisted(() => ({
  host: { changeCount: 1, text: 'host' },
  simulatorText: 'simulator',
  simulatorReadGate: Promise.resolve(),
  children: new Array<FakeChild>()
}))

vi.mock('@orca/process-host', () => ({
  runProcess: async (spec: { program: string }) => {
    if (spec.program === '/usr/bin/osascript') {
      return {
        code: 0,
        stdout: JSON.stringify(device.host),
        timedOut: false,
        stdoutTruncated: false
      }
    }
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
setSimulatorHostClipboard({
  enabled: () => enabled,
  write: async (text, shouldWrite) => {
    if (await shouldWrite()) {
      written.push(text)
    }
  }
})

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))
const copyInSimulator = (text: string, watcher = device.children.at(-1)): void => {
  device.simulatorText = text
  watcher?.stdout.write('com.apple.pasteboard.notify.changed\n')
}

describe('watchSimulatorClipboard', () => {
  beforeEach(() => {
    stopSimulatorClipboardWatches()
    written.length = 0
    enabled = true
    device.host = { changeCount: 1, text: 'host' }
    device.simulatorReadGate = Promise.resolve()
  })

  it('keeps a host copy made after a simulator copy that waited for an earlier read', async () => {
    const release = watchSimulatorClipboard('UDID')
    let finishFirstRead = (): void => {}
    device.simulatorReadGate = new Promise((resolve) => (finishFirstRead = resolve))
    copyInSimulator('first')
    await settle()
    copyInSimulator('second')
    await settle()
    device.host = { changeCount: 2, text: 'newer host copy' }
    device.simulatorReadGate = Promise.resolve()
    finishFirstRead()
    await settle()

    expect(written).toEqual([])
    release()
  })

  it('stays off after sync is turned off and on, until a pane opens the simulator again', async () => {
    const oldPaneRelease = watchSimulatorClipboard('UDID')
    const oldWatcher = device.children.at(-1)
    enabled = false
    stopSimulatorClipboardWatches()
    enabled = true
    copyInSimulator('ignored', oldWatcher)
    await settle()
    expect(oldWatcher?.killed).toBe(true)
    expect(written).toEqual([])

    const newPaneRelease = watchSimulatorClipboard('UDID')
    const newWatcher = device.children.at(-1)
    oldPaneRelease()
    const watchersBefore = device.children.length
    const otherViewerRelease = watchSimulatorClipboard('UDID')
    expect(device.children.length).toBe(watchersBefore)
    copyInSimulator('synced', newWatcher)
    await settle()
    expect(written).toEqual(['synced'])

    otherViewerRelease()
    newPaneRelease()
    expect(newWatcher?.killed).toBe(true)
  })
})
