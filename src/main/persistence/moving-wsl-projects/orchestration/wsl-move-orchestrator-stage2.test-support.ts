/**
 * The Stage 2 flip end to end for tests: the cached remote policy read the way launch reads it,
 * the real policy downloader over a fake fetch, the real host readiness check, and the
 * orchestrator between them. Only I/O is faked.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi, type Mock } from 'vitest'
import { wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslMoveOrchestratorRecord } from '#shared/wsl-move/wsl-move-orchestrator-types'
import { configureWslHostsGateFromDisk } from '../../../wsl/host-lifecycle/wsl-host-gate-startup'
import {
  WslHostsPolicyLiveUpdater,
  wslHostsPolicyCacheFileName
} from '../../../wsl/host-lifecycle/wsl-hosts-policy-live-update'
import {
  resetWslMoveAutoMoveForTests,
  wslMoveAutoMovesBridgeProjectsForInstall
} from '../../../wsl/host-lifecycle/wsl-move-auto-move-policy'
import {
  prepareWslMoveHost,
  type WslMoveHostReadinessDeps
} from '../quiescence/wsl-move-host-readiness'
import type { WslDistroRunningState } from '../../../wsl/discovery/wsl-background-distro-gate'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, type Fake } from './wsl-move-orchestrator.test-support'
import {
  INSTALL_OUTSIDE_CODE_ROLLOUT,
  PACKAGED
} from '../../../wsl/host-lifecycle/wsl-move-auto-move-install.test-support'

/** Outside the code's rollout, so what a policy decides is what these tests see. */
export const INSTALL = INSTALL_OUTSIDE_CODE_ROLLOUT
export const APP_VERSION = '1.4.305'
export const WAKES = ['connect', 'project-opened', 'startup'] as const

type PolicyFields = Record<string, unknown>

/** What one policy download returns: a policy, raw text, or a failure. */
export type Download =
  | { policy: PolicyFields; revision: number }
  | { text: string }
  | { status: number }
  | { error: true }

export type Stage2Harness = {
  userDataPath: string
  ports: Fake
  orchestrator: () => WslMoveOrchestrator
  connect: Mock<WslMoveHostReadinessDeps['connect']>
  add: Mock<WslMoveHostReadinessDeps['add']>
  /** Distros the running-distro read confirms; empty means every distro is stopped. */
  running: string[]
  /** What the running-distro read says after WSL failed during a set-up. */
  runsPastFailure: WslDistroRunningState
  hostReady: boolean
  /** The user disconnected the host themselves. */
  keptDisconnected: boolean
  /** Launch with this policy cached (null: none), as the startup gate reads it. */
  launch: (fields: PolicyFields | null, revision?: number) => Promise<void>
  /** One run of the real policy downloader. */
  download: (result: Download) => Promise<void>
  /** Launch with the policy on, confirmed by this run's download. */
  switchOn: () => Promise<void>
  restartWith: (record: WslMoveOrchestratorRecord) => void
  saved: (
    state: WslMoveOrchestratorRecord['state'],
    answer: WslMoveOrchestratorRecord['answer']
  ) => WslMoveOrchestratorRecord
  expectNoMove: () => void
  dispose: () => Promise<void>
}

const policyText = (fields: PolicyFields, revision: number): string =>
  JSON.stringify({ version: 1, revision, wslHosts: 'allow', ...fields })

export function stage2Harness(): Stage2Harness {
  const userDataPath = mkdtempSync(join(tmpdir(), 'wsl-stage2-'))
  resetWslMoveAutoMoveForTests()
  let next: Download = { status: 404 }
  const updater = new WslHostsPolicyLiveUpdater({
    userDataPath,
    appVersion: APP_VERSION,
    isPackaged: true,
    fetch: async () => {
      const result = next
      if ('error' in result) {
        throw new Error('offline')
      }
      if ('status' in result) {
        return new Response('', { status: result.status })
      }
      return new Response(
        'text' in result ? result.text : policyText(result.policy, result.revision)
      )
    }
  })
  // The ports' closures read `harness` lazily, once it exists.
  const ports = fakePorts({
    appVersion: APP_VERSION,
    autoMovesBridgeProjects: () => wslMoveAutoMovesBridgeProjectsForInstall(INSTALL),
    isHostReady: vi.fn(() => harness.hostReady),
    prepareHost: vi.fn((distro: string, stillWanted: () => boolean) =>
      prepareWslMoveHost(
        {
          readRunningDistros: async () => ({ status: 'confirmed', distros: harness.running }),
          runsPastFailure: async () => harness.runsPastFailure,
          isHostReady: () => harness.hostReady,
          removalPending: () => false,
          hasHost: () => true,
          keptDisconnected: () => harness.keptDisconnected,
          connect: harness.connect,
          add: harness.add
        },
        distro,
        stillWanted
      )
    )
  })
  const harness: Stage2Harness = {
    userDataPath,
    ports,
    orchestrator: () => orchestrator,
    connect: vi.fn<WslMoveHostReadinessDeps['connect']>(async () => {
      harness.hostReady = true
    }),
    add: vi.fn<WslMoveHostReadinessDeps['add']>(async (): Promise<WslHostAddResult> => ({
      ok: true,
      environmentId: 'wsl-ubuntu'
    })),
    running: ['Ubuntu'],
    runsPastFailure: 'running',
    hostReady: false,
    keptDisconnected: false,
    launch: async (fields, revision = 1) => {
      if (fields) {
        writeFileSync(
          join(userDataPath, wslHostsPolicyCacheFileName('stable')),
          policyText(fields, revision)
        )
      }
      await configureWslHostsGateFromDisk(userDataPath, APP_VERSION, PACKAGED)
    },
    download: async (result) => {
      next = result
      await updater.start()
      updater.stop()
    },
    switchOn: async () => {
      await harness.launch({ autoMoveStage2Hardened: true })
      await harness.download({ policy: { autoMoveStage2Hardened: true }, revision: 1 })
    },
    restartWith: (record) => {
      orchestrator.dispose()
      ports.load = () => ({
        kind: 'readable',
        records: new Map([[wslMoveJournalKey(record.distro), record]]),
        unknownKeys: new Set()
      })
      orchestrator = new WslMoveOrchestrator(ports)
    },
    saved: (state, answer) => ({
      distro: 'Ubuntu',
      state,
      attempts: 0,
      appVersion: APP_VERSION,
      updatedAt: 0,
      answer
    }),
    expectNoMove: () => {
      expect(ports.preview).not.toHaveBeenCalled()
      expect(ports.start).not.toHaveBeenCalled()
    },
    dispose: async () => {
      updater.stop()
      await orchestrator.whenIdle()
      orchestrator.dispose()
      resetWslMoveAutoMoveForTests()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  }
  let orchestrator = new WslMoveOrchestrator(ports)
  return harness
}
