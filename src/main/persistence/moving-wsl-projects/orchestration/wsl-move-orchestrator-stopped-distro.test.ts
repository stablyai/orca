// Nothing tells Orca that a stopped distro was started from outside: its own move keeps checking.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execTimeout } from '../../../ssh/remote-exec/exec-timeout.test-support'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { WSL_MOVE_TURN_LIMIT_MS } from './wsl-move-one-at-a-time'
import { WSL_MOVE_USER_ASK_LAPSE_MS } from './wsl-move-orchestrator-retake'
import { blocker, fakePorts, moved, ready, stateOf } from './wsl-move-orchestrator.test-support'
import { stage2Harness, type Stage2Harness } from './wsl-move-orchestrator-stage2.test-support'

const FIVE_MINUTES = 5 * 60_000
const HOUR = 60 * 60_000

let stage2: Stage2Harness
beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  stage2 = stage2Harness()
  await stage2.switchOn()
  stage2.running = []
})
afterEach(async () => {
  await stage2.dispose()
  vi.restoreAllMocks()
})

it('moves a project whose stopped distro is started later, without a new wake', async () => {
  const { ports } = stage2
  await stage2.orchestrator().trigger('Ubuntu', 'project-restored')
  await ports.advance(FIVE_MINUTES)
  await ports.advance(FIVE_MINUTES)
  expect(stage2.connect).not.toHaveBeenCalled()
  stage2.expectNoMove()

  stage2.running = ['Ubuntu']
  await ports.advance(FIVE_MINUTES)
  expect(ports.start).toHaveBeenCalledTimes(1)
  expect(stateOf(stage2.orchestrator(), 'Ubuntu')).toEqual({ kind: 'done', migrationId: 'm1' })
})

it('tries again by itself after the host could not be set up, only while the distro runs', async () => {
  const { ports } = stage2
  stage2.running = ['Ubuntu']
  stage2.connect.mockRejectedValueOnce(new Error('could not download Node'))
  await stage2.orchestrator().trigger('Ubuntu', 'project-restored')
  expect(stateOf(stage2.orchestrator(), 'Ubuntu')).toMatchObject({
    kind: 'backoff',
    error: 'could not download Node'
  })

  stage2.running = []
  await ports.advance(FIVE_MINUTES)
  expect(stage2.connect).toHaveBeenCalledTimes(1)
  stage2.expectNoMove()

  stage2.running = ['Ubuntu']
  await ports.advance(FIVE_MINUTES)
  expect(ports.start).toHaveBeenCalledTimes(1)
})

// What `wsl --terminate` leaves of the command it ends.
const cutOff = () => Object.assign(new Error('failed (exit 1): '), { exitCode: 1, stdout: '' })

it.each(['stopped', 'unverifiable', 'running'] as const)(
  'counts a failed set-up at once only while the distro runs: %s',
  async (runsPastFailure) => {
    const { ports } = stage2
    const failures = () => stage2.orchestrator().list()[0]?.failing?.tries ?? 0
    const first = runsPastFailure === 'running' ? 1 : 0
    stage2.running = ['Ubuntu']
    stage2.runsPastFailure = runsPastFailure
    stage2.connect.mockRejectedValueOnce(cutOff()).mockRejectedValueOnce(cutOff())
    await stage2.orchestrator().trigger('Ubuntu', 'project-restored')
    expect(failures()).toBe(first)

    stage2.running = []
    await ports.advance(FIVE_MINUTES)
    expect(stage2.connect).toHaveBeenCalledTimes(1)
    // Twice in a row, the set-up itself may be what ends the distro.
    stage2.running = ['Ubuntu']
    await ports.advance(FIVE_MINUTES)
    expect(failures()).toBe(first + 1)

    await ports.advance(6 * FIVE_MINUTES)
    expect(ports.start).toHaveBeenCalledTimes(1)
  }
)

it.each([
  ['running', 0],
  ['unverifiable', 0],
  ['stopped', 1]
] as const)(
  'never counts a set-up the computer slept through, unless the distro stopped: %s',
  async (runsPastFailure, counted) => {
    const { ports } = stage2
    const failures = () => stage2.orchestrator().list()[0]?.failing?.tries ?? 0
    stage2.running = ['Ubuntu']
    stage2.runsPastFailure = runsPastFailure
    stage2.connect
      .mockRejectedValueOnce(await execTimeout(HOUR))
      .mockRejectedValueOnce(await execTimeout(HOUR))
    await stage2.orchestrator().trigger('Ubuntu', 'project-restored')
    expect(failures()).toBe(0)
    await ports.advance(FIVE_MINUTES)
    expect(stage2.connect).toHaveBeenCalledTimes(2)
    expect(failures()).toBe(counted)

    await ports.advance(6 * FIVE_MINUTES)
    expect(ports.start).toHaveBeenCalledTimes(1)
  }
)

it('never counts it while a move the user asked for waits either', async () => {
  const { ports } = stage2
  const orchestrator = stage2.orchestrator()
  stage2.running = ['Ubuntu']
  stage2.hostReady = true
  vi.mocked(ports.preview).mockResolvedValueOnce(ready('Ubuntu', [blocker]))
  await orchestrator.userAction('Ubuntu', 'retry')
  await orchestrator.whenIdle()

  stage2.hostReady = false
  stage2.connect.mockRejectedValueOnce(await execTimeout(HOUR))
  await ports.advance(FIVE_MINUTES / 5)
  expect(stage2.connect).toHaveBeenCalledTimes(1)
  expect(orchestrator.list()[0]?.failing?.tries ?? 0).toBe(0)

  await ports.advance(FIVE_MINUTES)
  expect(ports.start).toHaveBeenCalledTimes(1)
})

it('counts no failure when the user disconnects the host during the check for a stop', async () => {
  stage2.running = ['Ubuntu']
  vi.spyOn(stage2, 'runsPastFailure', 'get').mockImplementation(() => {
    stage2.keptDisconnected = true
    return 'running'
  })
  stage2.connect.mockRejectedValueOnce(cutOff())
  await stage2.orchestrator().trigger('Ubuntu', 'project-restored')
  expect(stage2.keptDisconnected).toBe(true)
  expect(stage2.orchestrator().list()[0]?.failing).toBeUndefined()
})

it('goes on by itself with an earlier move whose host set-up a stop cut off', async () => {
  const { ports } = stage2
  let unsettled = true
  vi.mocked(ports.unsettledMove).mockImplementation(() => (unsettled ? 'in-doubt' : null))
  vi.mocked(ports.settleMove).mockImplementation(async () => {
    unsettled = false
    return null
  })
  stage2.restartWith(stage2.saved({ kind: 'pending' }, null))
  stage2.running = ['Ubuntu']
  stage2.runsPastFailure = 'unverifiable'
  stage2.connect.mockRejectedValueOnce(cutOff())
  await stage2.orchestrator().trigger('Ubuntu', 'connect')
  expect(ports.settleMove).not.toHaveBeenCalled()
  await ports.advance(FIVE_MINUTES)
  expect(ports.settleMove).toHaveBeenCalledTimes(1)
})

it('moves at once when the user sets the failed host up by hand', async () => {
  stage2.running = ['Ubuntu']
  stage2.connect.mockRejectedValueOnce(new Error('could not download Node'))
  await stage2.orchestrator().trigger('Ubuntu', 'project-restored')
  stage2.expectNoMove()
  stage2.hostReady = true
  await stage2.orchestrator().trigger('Ubuntu', 'connect')
  expect(stage2.ports.start).toHaveBeenCalledTimes(1)
})

describe('the check of every distro', () => {
  let running: string[] | null
  let turnedOn: boolean
  const ports = fakePorts()
  let orchestrator: WslMoveOrchestrator
  const started = () => vi.mocked(ports.start).mock.calls.map(([distro]) => distro)
  beforeEach(() => {
    running = ['Ubuntu', 'Debian']
    turnedOn = true
    Object.assign(
      ports,
      fakePorts({
        listKnownDistros: async () => ['Ubuntu', 'Debian', 'Fedora', 'NoProjects'],
        autoMoveEnabled: () => turnedOn,
        isHostReady: () => false,
        hasUnmovedProject: (distro) => distro !== 'NoProjects',
        prepareHost: vi.fn(async (distro: string) =>
          !running ? 'unverifiable' : running.includes(distro) ? 'ready' : 'not-running'
        )
      })
    )
    orchestrator = new WslMoveOrchestrator(ports)
  })
  afterEach(async () => {
    await orchestrator.whenIdle()
    orchestrator.dispose()
  })

  it('moves the running ones, and a stopped one once it is started from outside', async () => {
    await orchestrator.checkEveryDistro()
    expect(started()).toEqual(['Ubuntu', 'Debian'])
    running = ['Fedora']
    await ports.advance(FIVE_MINUTES)
    expect(started()).toEqual(['Ubuntu', 'Debian', 'Fedora'])
  })

  it('checks again when the first answer could not tell what runs', async () => {
    running = null
    await orchestrator.checkEveryDistro()
    expect(started()).toEqual([])
    running = ['Ubuntu']
    await ports.advance(FIVE_MINUTES)
    expect(started()).toEqual(['Ubuntu'])
  })

  it('comes back when the installed distros could not be listed', async () => {
    const list = vi.spyOn(ports, 'listKnownDistros').mockResolvedValueOnce(null)
    await orchestrator.checkEveryDistro()
    expect(started()).toEqual([])
    await ports.advance(FIVE_MINUTES)
    expect(list).toHaveBeenCalledTimes(2)
    expect(started()).toEqual(['Ubuntu', 'Debian'])
  })

  it('reads the stored choices again when they could not be read at launch', async () => {
    orchestrator.dispose()
    const readable = ports.load
    ports.load = () => ({ kind: 'unreadable' })
    orchestrator = new WslMoveOrchestrator(ports)
    await orchestrator.checkEveryDistro()
    expect(started()).toEqual([])
    ports.load = readable
    await ports.advance(FIVE_MINUTES)
    expect(started()).toEqual(['Ubuntu', 'Debian'])
  })

  it('checks again when moves were off while a distro waited its turn', async () => {
    let finishUbuntu = (): void => {}
    vi.mocked(ports.start).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finishUbuntu = resolve))
      return moved
    })
    const checked = orchestrator.checkEveryDistro()
    await ports.advance(0)
    turnedOn = false
    finishUbuntu()
    await checked
    expect(started()).toEqual(['Ubuntu'])
    turnedOn = true
    await orchestrator.checkEveryDistro()
    expect(started()).toContain('Debian')
  })

  it('lets the next distro go when a move never ends', async () => {
    let finishUbuntu = (): void => {}
    vi.mocked(ports.start).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finishUbuntu = resolve))
      return moved
    })
    const checked = orchestrator.checkEveryDistro()
    await ports.advance(0)
    await ports.advance(WSL_MOVE_TURN_LIMIT_MS - 1)
    expect(started()).toEqual(['Ubuntu'])
    await ports.advance(1)
    expect(started()).toEqual(['Ubuntu', 'Debian'])
    finishUbuntu()
    await checked
  })

  it('never moves two at once, and a waiting one lets the user go first', async () => {
    let finishUbuntu = (): void => {}
    vi.mocked(ports.start).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finishUbuntu = resolve))
      return moved
    })
    const checked = orchestrator.checkEveryDistro()
    await ports.advance(0)
    expect(started()).toEqual(['Ubuntu'])

    await orchestrator.userAction('Debian', 'retry')
    await ports.advance(0)
    expect(started()).toEqual(['Ubuntu', 'Debian'])
    finishUbuntu()
    await checked
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ kind: 'done' })
  })

  it('waits for a move the user asked for that resumes by itself', async () => {
    vi.mocked(ports.preview).mockResolvedValueOnce(ready('Debian', [blocker]))
    await orchestrator.userAction('Debian', 'retry')
    await orchestrator.whenIdle()
    expect(stateOf(orchestrator, 'Debian')).toMatchObject({ kind: 'deferred' })

    let finishDebian = (): void => {}
    vi.mocked(ports.start).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finishDebian = resolve))
      return moved
    })
    void orchestrator.trigger('Debian', 'connect')
    await ports.advance(0)
    expect(started()).toEqual(['Debian'])
    const checked = orchestrator.trigger('Ubuntu', 'launch-check')
    await ports.advance(0)
    expect(started()).toEqual(['Debian'])
    finishDebian()
    await checked
    expect(started()).toEqual(['Debian', 'Ubuntu'])
  })

  it('never waits for itself when what the user asked for lapsed', async () => {
    ports.isHostReady = () => true
    vi.mocked(ports.preview).mockResolvedValueOnce(ready('Debian', [blocker]))
    await orchestrator.userAction('Debian', 'retry')
    await orchestrator.whenIdle()
    await ports.advance(WSL_MOVE_USER_ASK_LAPSE_MS)
    expect(started()).toEqual(['Debian'])
  })
})
