import type { Repo } from '#shared/repository/repo-types'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { notifyWorktreeActivity } from '../../../workspaces/catalog/worktree-activity-signal'
import { RuntimeClientEventBus } from '../../client/events/runtime-client-event-bus'
import { installWindowlessWorktreeChangeCheck } from './windowless-worktree-change-check'

// The reads themselves: any path that reaches this one would start its distro.
const read = vi.hoisted(() => vi.fn(async (_repoPath: string) => ({ fingerprint: 'changed' })))
vi.mock('./repo-worktree-admin-fingerprint', () => ({
  createLocalAdminFingerprintVerifier: (repo: Repo) => ({ probe: () => read(repo.path) })
}))

const platform = process.platform

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.useRealTimers()
  read.mockClear()
})

function clientBus() {
  return new RuntimeClientEventBus({
    makeTitleGateKey: (title) => title,
    onConsumerAvailabilityChanged: () => {}
  })
}

function connect(clients: RuntimeClientEventBus) {
  return clients.on(() => {}, { clientStream: true })
}

function connectedBus() {
  const clients = clientBus()
  connect(clients)
  return clients
}

function installFor(
  worktreesByRepoPath: Record<string, string[]>,
  announce = (_id: string) => {},
  clients = connectedBus()
) {
  const repos = Object.keys(worktreesByRepoPath).map((path): Repo => ({
    id: path,
    path,
    displayName: path,
    badgeColor: '',
    addedAt: 0
  }))
  return installWindowlessWorktreeChangeCheck({
    getRepos: () => repos,
    repoScans: {
      peekObservation: (repo) => ({
        current: true,
        latestScanFailed: false,
        observation: {
          outcome: {
            kind: 'rows',
            worktrees: worktreesByRepoPath[repo.path]!.map((path) => ({
              path,
              head: '',
              branch: '',
              isBare: false,
              isMainWorktree: path === repo.path
            }))
          },
          startedAt: 0,
          completedAt: 0,
          confirmedAt: 0,
          generation: 0,
          revision: 0,
          adminFingerprint: 'listed',
          startedBy: 'runtime',
          witness: undefined
        }
      })
    },
    clients,
    announce
  })
}

it('reads no files of a project in a distro, or with a worktree in one, on Windows', async () => {
  const distro = '\\\\wsl.localhost\\Ubuntu\\home\\me'
  const worktreesByRepoPath = {
    [`${distro}\\app`]: [`${distro}\\app`],
    'C:\\mixed': ['C:\\mixed', `${distro}\\mixed-feature`],
    'C:\\plain': ['C:\\plain']
  }
  const stop = installFor(worktreesByRepoPath)

  for (const path of Object.keys(worktreesByRepoPath)) {
    notifyWorktreeActivity(`${path}::${path}`)
  }
  await vi.advanceTimersByTimeAsync(10_000)
  stop()

  expect(read.mock.calls).toEqual([['C:\\plain']])
})

it('announces a change whose only signal came right after a check', async () => {
  const announced: string[] = []
  const stop = installFor({ 'C:\\plain': ['C:\\plain'] }, (repoId) => announced.push(repoId))
  read.mockResolvedValueOnce({ fingerprint: 'listed' })
  notifyWorktreeActivity('C:\\plain::C:\\plain')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(announced).toEqual([])

  notifyWorktreeActivity('C:\\plain::C:\\plain')
  await vi.advanceTimersByTimeAsync(10_000)
  stop()

  expect(announced).toEqual(['C:\\plain'])
})

it('reads nothing while no client is connected, and tells the next one what it missed', async () => {
  const repoPath = 'C:\\plain'
  const announced: string[] = []
  const clients = clientBus()
  // The process's own listeners are not a client.
  clients.on(() => {})
  const stop = installFor({ [repoPath]: [repoPath] }, (repoId) => announced.push(repoId), clients)

  for (let step = 0; step < 5; step += 1) {
    notifyWorktreeActivity(`${repoPath}::${repoPath}`)
    await vi.advanceTimersByTimeAsync(10_000)
  }
  expect(read).not.toHaveBeenCalled()

  // This client drops while its catch-up read runs, so nobody hears that answer.
  let finishRead = () => {}
  read.mockImplementationOnce(
    () => new Promise((resolve) => (finishRead = () => resolve({ fingerprint: 'changed' })))
  )
  const disconnect = connect(clients)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(read).toHaveBeenCalledTimes(1)
  disconnect()
  finishRead()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(announced).toEqual([])

  connect(clients)
  await vi.advanceTimersByTimeAsync(10_000)
  stop()
  expect(announced).toEqual([repoPath])
})
