import { afterEach, expect, it, vi } from 'vitest'
import { setProjectsHiddenHosts } from '../../../../shared/project/catalog/hidden-projects'
import {
  forgetRelayedWslMachineContact,
  markRelayedWslMachineUnverified,
  noteRelayedWslMachineContactRegained,
  noteRelayedWslMachinesListed,
  relayedWslContactEpoch,
  setRelayedWslHosts
} from '../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { WorkspacePortScanResult } from '../../../../shared/workspace/ports/workspace-ports'
import { runWorkspacePortScanForTarget } from './workspace-port-scan-client'
import {
  refreshWorkspacePortScanForTarget,
  type WorkspacePortScanPublisher
} from './workspace-port-scan-refresh'
import { setWorkspacePortScanTargets, startWorkspacePortScan } from './workspace-port-scan-requests'

vi.mock('./workspace-port-scan-client', () => ({ runWorkspacePortScanForTarget: vi.fn() }))

const local = { kind: 'local' } as const
const remote = { kind: 'environment', environmentId: 'dev' } as const
const latest: WorkspacePortScanResult = { platform: 'linux', scannedAt: 2, ports: [] }

function createPublisher(): WorkspacePortScanPublisher {
  let scans: Record<string, WorkspacePortScanResult> = {}
  return {
    getWorkspacePortScansByKey: () => scans,
    replaceWorkspacePortScans: (next) => {
      scans = next
    }
  }
}

afterEach(() => {
  setWorkspacePortScanTargets([])
  setRelayedWslHosts([])
  forgetRelayedWslMachineContact(['win', 'other'])
  setProjectsHiddenHosts(new Set())
  vi.resetAllMocks()
})

it('rejects both stale successes and failures without invalidating another host', async () => {
  setWorkspacePortScanTargets([local, remote])
  const visible = Promise.withResolvers<WorkspacePortScanResult>()
  const opening = Promise.withResolvers<WorkspacePortScanResult>()
  const other = Promise.withResolvers<WorkspacePortScanResult>()
  vi.mocked(runWorkspacePortScanForTarget)
    .mockReturnValueOnce(visible.promise)
    .mockReturnValueOnce(other.promise)
    .mockReturnValueOnce(opening.promise)
    .mockResolvedValueOnce(latest)
  const publisher = createPublisher()
  const args = { ...publisher, runtimeTarget: remote }
  const pending = [
    refreshWorkspacePortScanForTarget({ ...args, mode: 'visible' }),
    refreshWorkspacePortScanForTarget({ ...publisher, runtimeTarget: local }),
    refreshWorkspacePortScanForTarget(args)
  ]
  await Promise.resolve() // Dispatch the opener before the explicit refresh supersedes it.
  await refreshWorkspacePortScanForTarget({ ...args, fresh: true })
  visible.resolve({ platform: 'linux', scannedAt: 1, ports: [] })
  opening.reject(new Error('old error'))
  other.resolve({ platform: 'darwin', scannedAt: 1, ports: [] })
  await Promise.all(pending)
  expect(publisher.getWorkspacePortScansByKey()).toEqual({
    'environment:dev:all': { platform: 'linux', scannedAt: 2, ports: [] },
    'local:all': { platform: 'darwin', scannedAt: 1, ports: [] }
  })
})

it('keeps an overlapping poll publishable until a quiet scan actually publishes', async () => {
  setWorkspacePortScanTargets([local])
  const publisher = createPublisher()
  const controller = new AbortController()
  const quiet = Promise.withResolvers<WorkspacePortScanResult>()
  vi.mocked(runWorkspacePortScanForTarget)
    .mockResolvedValueOnce({ ...latest, scannedAt: 1 })
    .mockReturnValueOnce(quiet.promise)
    .mockResolvedValueOnce(latest)
  const poll = startWorkspacePortScan(local, { mode: 'poll' })!
  const args = { ...publisher, runtimeTarget: local }
  const opening = refreshWorkspacePortScanForTarget({ ...args, signal: controller.signal })
  await poll.result
  controller.abort()
  quiet.resolve(latest)
  await opening
  expect(publisher.getWorkspacePortScansByKey()).toEqual({})
  expect(poll.isCurrent()).toBe(true)

  await refreshWorkspacePortScanForTarget(args)
  expect(poll.isCurrent()).toBe(false)
})

it('lets a visible caller publish a pending manual scan after its opener closes', async () => {
  setWorkspacePortScanTargets([local])
  const args = { ...createPublisher(), runtimeTarget: local }
  const opener = new AbortController()
  vi.mocked(runWorkspacePortScanForTarget).mockResolvedValueOnce(latest)
  const opening = refreshWorkspacePortScanForTarget({ ...args, signal: opener.signal })
  opener.abort()
  const visible = refreshWorkspacePortScanForTarget({
    ...args,
    mode: 'visible',
    signal: new AbortController().signal
  })
  await Promise.all([opening, visible])
  expect(args.getWorkspacePortScansByKey()).toEqual({ 'local:all': latest })
})

it('lets a poll publish a quiet manual scan after its opener closes', async () => {
  setWorkspacePortScanTargets([remote])
  const publisher = createPublisher()
  const controller = new AbortController()
  const quiet = Promise.withResolvers<WorkspacePortScanResult>()
  vi.mocked(runWorkspacePortScanForTarget).mockReturnValueOnce(quiet.promise)
  const opening = refreshWorkspacePortScanForTarget({
    ...publisher,
    runtimeTarget: remote,
    signal: controller.signal
  })
  const poll = startWorkspacePortScan(remote, { mode: 'visible', polling: true })
  controller.abort()
  quiet.resolve(latest)
  await opening
  expect(publisher.getWorkspacePortScansByKey()).toEqual({})
  expect(await poll?.result).toEqual(latest)
  expect(poll?.isCurrent()).toBe(true)
})

it('does not restore a departed host even if its key returns before the response', async () => {
  setWorkspacePortScanTargets([remote])
  const delayed = Promise.withResolvers<WorkspacePortScanResult>()
  vi.mocked(runWorkspacePortScanForTarget).mockReturnValueOnce(delayed.promise)
  const publisher = createPublisher()
  const pending = refreshWorkspacePortScanForTarget({ ...publisher, runtimeTarget: remote })
  await Promise.resolve()
  setWorkspacePortScanTargets([])
  setWorkspacePortScanTargets([remote])
  delayed.resolve(latest)
  await pending
  expect(publisher.getWorkspacePortScansByKey()).toEqual({})
})

const relay = {
  environmentId: 'relayed-wsl:win:Ubuntu',
  pairedEnvironmentId: 'win',
  pairedName: 'PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready'
} as const
const target = { kind: 'environment', environmentId: relay.environmentId } as const

it('publishes a manual WSL wake when the relay becomes ready in the same contact epoch', async () => {
  setRelayedWslHosts([{ ...relay, idle: true }])
  setWorkspacePortScanTargets([target])
  const wake = Promise.withResolvers<WorkspacePortScanResult>()
  vi.mocked(runWorkspacePortScanForTarget).mockReturnValueOnce(wake.promise)
  const publisher = createPublisher()
  const opening = refreshWorkspacePortScanForTarget({ ...publisher, runtimeTarget: target })
  await Promise.resolve()
  setRelayedWslHosts([relay])
  setWorkspacePortScanTargets([target])
  wake.resolve(latest)
  await opening
  expect(publisher.getWorkspacePortScansByKey()).toEqual({
    'environment:relayed-wsl:win:Ubuntu:all': latest
  })
})

it.each(['disconnect', 'idle'])(
  'only shares a WSL recovery within one contact epoch after %s',
  async (outage) => {
    const recover = () =>
      startWorkspacePortScan(target, { mode: 'visible', polling: true, fresh: true })!
    setRelayedWslHosts([relay])
    setWorkspacePortScanTargets([target])
    const delayed = Promise.withResolvers<WorkspacePortScanResult>()
    vi.mocked(runWorkspacePortScanForTarget)
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValue(latest)
    const first = recover()
    markRelayedWslMachineUnverified('other')
    expect(recover()).toBe(first)
    if (outage === 'disconnect') {
      markRelayedWslMachineUnverified('win')
      noteRelayedWslMachineContactRegained('win')
      noteRelayedWslMachinesListed(['win'], relayedWslContactEpoch())
    } else {
      setRelayedWslHosts([{ ...relay, idle: true }])
      setWorkspacePortScanTargets([target])
      setRelayedWslHosts([relay])
    }
    setWorkspacePortScanTargets([target])
    const second = recover()
    expect(recover()).toBe(second)
    delayed.resolve({ ...latest, scannedAt: 1, unavailableReason: 'offline' })
    await first.result
    expect(first.isCurrent()).toBe(false)
    expect(await second.result).toEqual(latest)
    expect(second.isCurrent()).toBe(true)
  }
)

it('excludes a newly shared host from publication and manual refresh', async () => {
  setWorkspacePortScanTargets([remote])
  vi.mocked(runWorkspacePortScanForTarget).mockResolvedValue(latest)
  const publisher = createPublisher()
  const pending = refreshWorkspacePortScanForTarget({ ...publisher, runtimeTarget: remote })
  setProjectsHiddenHosts(new Set(['runtime:dev']))
  expect(startWorkspacePortScan(remote, { fresh: true })).toBeNull()
  await pending
  expect(publisher.getWorkspacePortScansByKey()).toEqual({})
})

it('keeps a manual refresh current through passive ticks and the stop settlement gap', async () => {
  setWorkspacePortScanTargets([remote])
  const delayed = Promise.withResolvers<WorkspacePortScanResult>()
  vi.mocked(runWorkspacePortScanForTarget)
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValue(latest)
  const first = startWorkspacePortScan(remote, { fresh: true, holdUntilSettled: true })!
  expect(startWorkspacePortScan(remote, { mode: 'visible' })).toBeNull()
  delayed.resolve(latest)
  await first.result
  expect(startWorkspacePortScan(remote, { mode: 'poll' })).toBeNull()
  expect(first.isCurrent()).toBe(true)
  const settled = startWorkspacePortScan(remote, { fresh: true })!
  first.release()
  expect(startWorkspacePortScan(remote, { mode: 'poll' })).toBeNull()
  await settled.result
  expect(startWorkspacePortScan(remote, { mode: 'poll' })).not.toBeNull()
})

it.each(['activation', 'opener'])(
  'shares a manual scan when the %s queues first, then replaces it on reactivation',
  async (first) => {
    setWorkspacePortScanTargets([remote])
    const activate = () => startWorkspacePortScan(remote, { mode: 'poll', remoteActivation: true })!
    const open = () => startWorkspacePortScan(remote)!
    const delayed = Promise.withResolvers<WorkspacePortScanResult>()
    vi.mocked(runWorkspacePortScanForTarget).mockImplementation((_target, _repo, mode) =>
      mode === 'manual' ? delayed.promise : Promise.resolve({ ...latest, skipped: true })
    )
    const shared = first === 'activation' ? activate() : open()
    expect(first === 'activation' ? open() : activate()).toBe(shared)
    await Promise.resolve()
    const reopened = activate()
    delayed.resolve(latest)
    expect(await shared.result).toEqual(latest)
    expect(shared.isCurrent()).toBe(false)
    expect(await reopened.result).toEqual({ ...latest, skipped: true })
    expect(reopened.isCurrent()).toBe(true)
  }
)

it('replaces pre-activation remote polls while preserving an explicit refresh', async () => {
  setWorkspacePortScanTargets([remote])
  const activate = () => startWorkspacePortScan(remote, { mode: 'poll', remoteActivation: true })
  vi.mocked(runWorkspacePortScanForTarget).mockResolvedValue(latest)
  const empty = startWorkspacePortScan(remote, { mode: 'poll' })!
  const first = activate()!
  const reopened = activate()!
  expect(empty.isCurrent()).toBe(false)
  expect(first.isCurrent()).toBe(false)
  expect(reopened.isCurrent()).toBe(true)
  const manual = startWorkspacePortScan(remote, { fresh: true })!
  expect(activate()).toBeNull()
  await manual.result
  expect(manual.isCurrent()).toBe(true)
})

it('retains a host’s last listeners on a resolved failure until it reports a reachable empty scan', async () => {
  setWorkspacePortScanTargets([local])
  const publisher = createPublisher()
  const args = { ...publisher, runtimeTarget: local }
  const ports = [
    {
      kind: 'external' as const,
      id: 'tcp:3000',
      port: 3000,
      bindHost: '0.0.0.0',
      connectHost: 'localhost',
      protocol: 'http' as const
    }
  ]
  vi.mocked(runWorkspacePortScanForTarget)
    .mockResolvedValueOnce({ ...latest, ports })
    .mockResolvedValueOnce({ ...latest, platform: 'unknown', unavailableReason: 'offline' })
    .mockResolvedValueOnce(latest)
  await refreshWorkspacePortScanForTarget(args)
  await refreshWorkspacePortScanForTarget(args)
  expect(publisher.getWorkspacePortScansByKey()['local:all']).toEqual({
    platform: 'linux',
    scannedAt: 2,
    ports,
    unavailableReason: 'offline'
  })
  await refreshWorkspacePortScanForTarget(args)
  expect(publisher.getWorkspacePortScansByKey()['local:all']).toEqual(latest)
})
