import type {
  HeavyCommandPolicy,
  HeavyCommandQueueStatus
} from '../../shared/host-workloads/heavy-command-types'
import type { HeavyCommandQueue, HeavyCommandLease } from './heavy-command-queue'

export class HeavyCommandNotReadyError extends Error {}

export type HeavyCommandRequestBody =
  | { kind: 'status'; monitor?: boolean }
  | { kind: 'configure'; policy: HeavyCommandPolicy }
  | { kind: 'control'; jobId: string; action: 'bypass' | 'cancel' }
  | { kind: 'enqueue'; input: Omit<Parameters<HeavyCommandQueue['enqueue']>[0], 'owner'> }
  | { kind: 'admit' | 'inheritedLease' | 'release'; lease: HeavyCommandLease }
  | { kind: 'started'; lease: HeavyCommandLease; pid: number }

export type HeavyCommandWorkerRequest = HeavyCommandRequestBody & { id: number; host: boolean }
export type HeavyCommandWorkerResponse =
  | { id: number; ok: false; error: string; notReady?: boolean }
  | ({ id: number; ok: true } & (
      | { kind: 'status' | 'configure' | 'control'; status: HeavyCommandQueueStatus }
      | { kind: 'enqueue'; lease: HeavyCommandLease }
      | { kind: 'admit'; admission: Awaited<ReturnType<HeavyCommandQueue['admit']>> }
      | { kind: 'inheritedLease'; valid: boolean }
      | { kind: 'release' | 'started' }
    ))
