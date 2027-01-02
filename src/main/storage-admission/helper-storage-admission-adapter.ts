import { isAbsolute } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import {
  hasControlChars,
  isValidAgentId,
  type StorageAdmissionAdapter,
  type StorageAdmissionAdapterResult,
  type StorageAdmissionPlan
} from './storage-admission-contract'
import type { StorageAdmissionHelperPolicy } from './storage-admission-policy'
import {
  parseHelperExitResult,
  terminateStorageAdmissionHelperGroup
} from './helper-storage-admission-process'

export { terminateStorageAdmissionHelperGroup }

const MAX_HELPER_STDOUT_BYTES = 64 * 1024

function buildHelperEnv(policy: StorageAdmissionHelperPolicy): Record<string, string> {
  const env: Record<string, string> = {}
  const baseAllowlist = new Set(['PATH', 'HOME', 'LANG', 'LC_ALL', 'SYSTEMROOT', 'WINDIR'])
  for (const key of policy.envAllowlist ?? []) {
    baseAllowlist.add(key)
  }
  for (const key of baseAllowlist) {
    const value = process.env[key]
    if (typeof value === 'string') {
      env[key] = value
    }
  }
  return env
}

/**
 * Bounded async adapter wrapping an operator-configured external admission helper.
 * Contract:
 *   - Exit 0: JSON stdout `{ workspace, build, cache, scratch, render, vm }`
 *   - Exit 64: usage error (terminal denial)
 *   - Exit 75: refusal (terminal denial)
 *   - Any other nonzero exit, signal exit, malformed/missing JSON, or timeout: terminal denial
 * Never holds build locks or creates root directories.
 */
export function createHelperStorageAdmissionAdapter(
  policy: StorageAdmissionHelperPolicy
): StorageAdmissionAdapter {
  return {
    evaluate(
      plan: StorageAdmissionPlan,
      signal: AbortSignal,
      deadlineMs: number
    ): Promise<StorageAdmissionAdapterResult> {
      if (!isAbsolute(policy.executable) || hasControlChars(policy.executable)) {
        return Promise.resolve({
          status: 'denied',
          code: 'policy_invalid',
          safeReason: 'Configured storage admission helper path is invalid',
          terminal: true
        })
      }
      if (!isValidAgentId(plan.agent)) {
        return Promise.resolve({
          status: 'denied',
          code: 'agent_id_invalid',
          safeReason: 'Agent identifier failed validation',
          terminal: true
        })
      }
      if (signal.aborted) {
        return Promise.resolve({
          status: 'denied',
          code: 'canceled',
          safeReason: 'Storage admission canceled before helper launch',
          terminal: true
        })
      }
      if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
        return Promise.resolve({
          status: 'denied',
          code: 'deadline_exceeded',
          safeReason: 'Storage admission deadline expired before helper launch',
          terminal: true
        })
      }

      const payload = JSON.stringify({
        attemptId: plan.attemptId,
        targetHost: plan.targetHost,
        executionIdentity: plan.executionIdentity,
        launchClass: plan.launchClass,
        route: plan.route,
        agent: plan.agent,
        cwd: plan.cwd,
        outputDestinations: plan.outputDestinations
      })

      return new Promise<StorageAdmissionAdapterResult>((resolve) => {
        let settled = false
        let stdoutBytes = 0
        const stdoutChunks: Buffer[] = []
        let child: ReturnType<typeof spawnProcess> | undefined
        let childPid: number | undefined
        let timer: NodeJS.Timeout | undefined

        const cleanup = (): void => {
          if (timer) {
            clearTimeout(timer)
            timer = undefined
          }
          signal.removeEventListener('abort', onAbort)
        }

        const finish = (result: StorageAdmissionAdapterResult, killGroup = false): void => {
          if (settled) {
            return
          }
          settled = true
          cleanup()
          if (killGroup) {
            const spawnedChild = child
            const closed = new Promise<void>((resolveClosed) => {
              if (
                !spawnedChild ||
                !childPid ||
                spawnedChild.exitCode !== null ||
                spawnedChild.signalCode !== null
              ) {
                resolveClosed()
                return
              }
              const t = setTimeout(resolveClosed, 400)
              t.unref()
              spawnedChild.once('close', () => {
                clearTimeout(t)
                resolveClosed()
              })
            })
            void terminateStorageAdmissionHelperGroup(childPid)
              .then((verified) => {
                if (!verified && childPid) {
                  console.warn(
                    '[storage-admission]',
                    JSON.stringify({ event: 'storage-admission-kill-unverified', pid: childPid })
                  )
                }
                return closed
              })
              .finally(() => resolve(result))
            return
          }
          resolve(result)
        }

        const onAbort = (): void => {
          finish(
            {
              status: 'denied',
              code: 'canceled',
              safeReason: 'Storage admission canceled while helper was running',
              terminal: true
            },
            true
          )
        }

        signal.addEventListener('abort', onAbort, { once: true })
        timer = setTimeout(
          () => {
            finish(
              {
                status: 'denied',
                code: 'deadline_exceeded',
                safeReason: `Storage admission helper exceeded ${Math.ceil(deadlineMs)}ms deadline`,
                terminal: true
              },
              true
            )
          },
          Math.max(1, Math.ceil(deadlineMs))
        )
        timer.unref()

        try {
          child = spawnProcess({
            program: policy.executable,
            args: [...(policy.args ?? [])],
            detached: process.platform !== 'win32',
            stdio: ['pipe', 'pipe', 'pipe'],
            env: buildHelperEnv(policy)
          })
          childPid = child.pid
        } catch {
          finish({
            status: 'denied',
            code: 'helper_failed',
            safeReason: 'Storage admission helper failed to spawn',
            terminal: true
          })
          return
        }

        child.stdout?.on('data', (chunk: Buffer) => {
          if (settled) {
            return
          }
          stdoutBytes += chunk.length
          if (stdoutBytes > MAX_HELPER_STDOUT_BYTES) {
            finish(
              {
                status: 'denied',
                code: 'malformed_response',
                safeReason: 'Storage admission helper stdout exceeded size limit',
                terminal: true
              },
              true
            )
            return
          }
          stdoutChunks.push(chunk)
        })

        child.stderr?.resume()

        child.once('error', () => {
          finish({
            status: 'denied',
            code: 'helper_failed',
            safeReason: 'Storage admission helper failed to execute',
            terminal: true
          })
        })

        child.once('close', (code, exitSignal) => {
          if (settled) {
            return
          }
          finish(parseHelperExitResult(code, exitSignal, stdoutChunks))
        })

        child.stdin?.on('error', () => {})
        try {
          child.stdin?.end(payload)
        } catch {
          // Helper may exit before reading stdin; 'close' handles its verdict.
        }
      })
    }
  }
}
