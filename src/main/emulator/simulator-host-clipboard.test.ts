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
  copyReachesSimulator: true,
  readBackFails: false,
  // Count reads that succeed before the rest fail; Infinity never fails.
  countReadsLeft: Number.POSITIVE_INFINITY,
  children: new Array<FakeChild>()
}))

vi.mock('./emulator-gesture-sender', () => ({ sendServeSimFrameSequence: async () => {} }))

vi.mock('@orca/process-host', () => ({
  runProcess: async (spec: { program: string; args: string[]; input?: string }) => {
    if (spec.program === '/usr/bin/osascript') {
      device.hostReads += 1
      const countOnly = !spec.args.some((arg) => arg.includes('stringForType'))
      if (countOnly && device.countReadsLeft-- <= 0) {
        return { code: 1, stdout: '', timedOut: false, stdoutTruncated: false }
      }
      return {
        code: 0,
        stdout: countOnly ? `${device.host.changeCount}\n` : JSON.stringify(device.host),
        timedOut: false,
        stdoutTruncated: false
      }
    }
    if (spec.input !== undefined) {
      if (device.copyReachesSimulator) {
        device.simulatorText = spec.input
      }
      return { code: 0, stdout: '' }
    }
    if (device.readBackFails) {
      return { code: 1, stdout: '' }
    }
    device.simulatorReads += 1
    const text = device.simulatorText
    // A gate holds only the next simulator read.
    const gate = device.simulatorReadGate
    device.simulatorReadGate = Promise.resolve()
    await gate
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

const {
  setSimulatorHostClipboard,
  simulatorClipboardSyncTicket,
  stopSimulatorClipboardWatches,
  watchSimulatorClipboard
} = await import('./simulator-host-clipboard')
const { runSimulatorPasteCommand, typeSimulatorText } = await import('./simulator-text-input')

let enabled = true
const written: string[] = []
const decisions: boolean[] = []
setSimulatorHostClipboard({
  enabled: () => enabled,
  write: async (text, shouldWrite, afterWrite) => {
    const write = await shouldWrite()
    if (write) {
      written.push(text)
      device.host = { changeCount: device.host.changeCount + 1, text }
      await afterWrite()
    }
    decisions.push(write)
  }
})

const showSimulator = (): (() => void) =>
  watchSimulatorClipboard('UDID', simulatorClipboardSyncTicket())

const pasteFromOrca = (text: string): Promise<void> =>
  typeSimulatorText({
    udid: 'UDID',
    text,
    paste: true,
    wsUrl: 'ws://serve-sim',
    usHardwareKeyboard: async () => false,
    typeKeys: async () => {},
    pasteKeyCode: async () => 'KeyV'
  }).catch(() => {})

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
    device.copyReachesSimulator = true
    device.readBackFails = false
    device.countReadsLeft = Number.POSITIVE_INFINITY
  })

  it('starts no watcher and reads no clipboard while sync is off', async () => {
    enabled = false
    const watchersBefore = device.children.length
    showSimulator()()
    await runSimulatorPasteCommand('UDID', async () => {})

    expect(device.children.length).toBe(watchersBefore)
    expect(device.hostReads).toBe(0)
    expect(device.simulatorReads).toBe(0)
  })

  it('writes nothing when the host clipboard cannot be read right before the write', async () => {
    const release = showSimulator()
    // The snapshot's count read succeeds; the one in the queue fails.
    device.countReadsLeft = 1
    copyInSimulator('copied by the person')

    await vi.waitFor(() => expect(decisions).toEqual([false]))
    expect(written).toEqual([])
    release()
  })

  it('keeps a host copy made after a simulator copy that waited for an earlier read', async () => {
    const release = showSimulator()
    const finishFirstRead = await copyTwiceWhileFirstIsRead()
    device.host = { changeCount: 2, text: 'newer host copy' }
    finishFirstRead()
    await vi.waitFor(() => expect(device.simulatorReads).toBe(2))
    // Passes run one at a time, so a later copy syncing means both earlier ones were dropped.
    copyInSimulator('later copy')

    await vi.waitFor(() => expect(written).toEqual(['later copy']))
    release()
  })

  it('syncs a simulator copy made while the previous one was being written', async () => {
    const release = showSimulator()
    const finishFirstRead = await copyTwiceWhileFirstIsRead()
    finishFirstRead()

    await vi.waitFor(() => expect(written).toEqual(['first', 'second']))
    release()
  })

  it('stays off after sync is turned off and on, until a pane opens the simulator again', async () => {
    const oldPaneTicket = simulatorClipboardSyncTicket()
    const oldPaneRelease = watchSimulatorClipboard('UDID', oldPaneTicket)
    const oldWatcher = device.children.at(-1)
    enabled = false
    stopSimulatorClipboardWatches()
    enabled = true
    expect(oldWatcher?.killed).toBe(true)
    // A reconnecting stream of the old pane reuses its ticket and must not start a watch.
    const watchersAfterStop = device.children.length
    watchSimulatorClipboard('UDID', oldPaneTicket)()
    expect(device.children.length).toBe(watchersAfterStop)
    const delivered = new Promise((resolve) => oldWatcher?.stdout.once('data', resolve))
    copyInSimulator('ignored', oldWatcher)
    await delivered
    expect(device.hostReads).toBe(0)

    const newPaneRelease = showSimulator()
    const newWatcher = device.children.at(-1)
    oldPaneRelease()
    const watchersBefore = device.children.length
    const otherViewerRelease = showSimulator()
    expect(device.children.length).toBe(watchersBefore)
    copyInSimulator('synced', newWatcher)
    await vi.waitFor(() => expect(written).toEqual(['synced']))

    otherViewerRelease()
    newPaneRelease()
    expect(newWatcher?.killed).toBe(true)
  })

  it('does not sync text Orca pasted once more unconfirmed pastes followed than it tracks', async () => {
    const release = showSimulator()
    device.readBackFails = true
    await pasteFromOrca('pasted by Orca')
    device.copyReachesSimulator = false
    for (const later of ['later 1', 'later 2', 'later 3', 'later 4']) {
      await pasteFromOrca(later)
    }
    device.readBackFails = false
    const simulatorReadsBefore = device.simulatorReads
    copyInSimulator('pasted by Orca')
    await vi.waitFor(() => expect(device.simulatorReads).toBe(simulatorReadsBefore + 1))

    device.copyReachesSimulator = true
    await pasteFromOrca('confirmed paste')
    copyInSimulator('copied by the person')
    await vi.waitFor(() => expect(written).toEqual(['copied by the person']))
    release()
  })

  it('does not sync text a serve-sim paste command put on the simulator', async () => {
    const release = showSimulator()
    await runSimulatorPasteCommand('UDID', async () => {
      copyInSimulator("an agent's text")
      await vi.waitFor(() => expect(device.simulatorReads).toBe(1))
    })
    copyInSimulator("an agent's text")
    await vi.waitFor(() => expect(device.simulatorReads).toBe(3))
    copyInSimulator('copied by the person')

    await vi.waitFor(() => expect(written).toEqual(['copied by the person']))
    release()
  })

  it('syncs text Orca pasted earlier once the person copies it after other text', async () => {
    const release = showSimulator()
    await pasteFromOrca('pasted by Orca')
    copyInSimulator('copied by the person')
    await vi.waitFor(() => expect(written).toEqual(['copied by the person']))
    copyInSimulator('pasted by Orca')

    await vi.waitFor(() => expect(written).toEqual(['copied by the person', 'pasted by Orca']))
    release()
  })

  it('syncs a simulator copy made after a host copy while an earlier read was running', async () => {
    const release = showSimulator()
    const finishFirstRead = await copyTwiceWhileFirstIsRead()
    device.host = { changeCount: 2, text: 'host copy' }
    const hostReadsBefore = device.hostReads
    copyInSimulator('third')
    await vi.waitFor(() => expect(device.hostReads).toBe(hostReadsBefore + 1))
    finishFirstRead()

    await vi.waitFor(() => expect(written).toEqual(['third']))
    release()
  })

  it('does not sync text Orca pasted while a simulator read was running', async () => {
    const release = showSimulator()
    let finishRead = (): void => {}
    device.simulatorReadGate = new Promise((resolve) => (finishRead = resolve))
    copyInSimulator('pasted by Orca')
    await vi.waitFor(() => expect(device.simulatorReads).toBe(1))
    await pasteFromOrca('pasted by Orca')
    await pasteFromOrca('pasted later')
    finishRead()
    copyInSimulator('copied by the person')

    await vi.waitFor(() => expect(written).toEqual(['copied by the person']))
    release()
  })
})
