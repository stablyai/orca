import { lstat, stat } from 'node:fs/promises'
import {
  STORAGE_ADMISSION_OUTPUT_KINDS,
  type StorageAdmissionAdapter,
  type StorageAdmissionAdapterResult,
  type StorageAdmissionPlan
} from './storage-admission-contract'
import type { StorageAdmissionNativePolicy } from './storage-admission-policy'

/**
 * Hot-path native filesystem and execution-identity adapter.
 * Performs read-only checks only: never creates directories and never holds build locks.
 */
export function createNativeStorageAdmissionAdapter(
  policy: StorageAdmissionNativePolicy
): StorageAdmissionAdapter {
  return {
    async evaluate(
      plan: StorageAdmissionPlan,
      signal: AbortSignal
    ): Promise<StorageAdmissionAdapterResult> {
      if (signal.aborted) {
        return {
          status: 'denied',
          code: 'canceled',
          safeReason: 'Storage admission canceled before native checks',
          terminal: true
        }
      }
      if (
        policy.expectedUid !== undefined &&
        plan.executionIdentity.uid !== null &&
        plan.executionIdentity.uid !== policy.expectedUid
      ) {
        return {
          status: 'denied',
          code: 'identity_mismatch',
          safeReason: 'Execution UID does not match storage admission policy',
          terminal: true
        }
      }
      const rootDevice =
        policy.requireSeparateMount && process.platform !== 'win32'
          ? await stat('/').then(
              (info) => info.dev,
              () => null
            )
          : null
      if (policy.requireSeparateMount && process.platform !== 'win32' && rootDevice === null) {
        return {
          status: 'denied',
          code: 'refused',
          safeReason: 'Unable to verify root mount device',
          terminal: true
        }
      }
      for (const kind of STORAGE_ADMISSION_OUTPUT_KINDS) {
        if (signal.aborted) {
          return {
            status: 'denied',
            code: 'canceled',
            safeReason: 'Storage admission canceled during native checks',
            terminal: true
          }
        }
        const rootPath = policy.roots[kind]
        let info: Awaited<ReturnType<typeof lstat>>
        try {
          info = await lstat(rootPath)
        } catch {
          return {
            status: 'denied',
            code: 'refused',
            safeReason: `Configured storage root "${kind}" is unavailable`,
            terminal: true
          }
        }
        if (info.isSymbolicLink() || !info.isDirectory()) {
          return {
            status: 'denied',
            code: 'invalid_root_path',
            safeReason: `Configured storage root "${kind}" is not a real directory`,
            terminal: true
          }
        }
        if (rootDevice !== null && info.dev === rootDevice) {
          return {
            status: 'denied',
            code: 'refused',
            safeReason: `Configured storage root "${kind}" must not reside on the root filesystem`,
            terminal: true
          }
        }
      }
      return {
        status: 'admitted',
        canonicalRoots: { ...policy.roots },
        canonicalCwd: policy.roots.workspace,
        agent: plan.agent,
        executionIdentity: { ...plan.executionIdentity }
      }
    }
  }
}
