// Reads and decides the network-rule proposals OpenShell drafts for Orca's sandboxes. Callers pass a
// runtime id; the sandbox name and gateway come from Orca's own runtime record, never the caller.
import { homedir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { listEphemeralVmRuntimes } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { onEphemeralVmRuntimesChanged } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-events'
import type { EphemeralVmRuntimeRecord } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import {
  parseOpenShellRuleChunks,
  type OpenShellAccessRequestList
} from '../../../shared/remote-runtime/openshell/openshell-access-requests'
import { isOpenShellRecipe } from '../../../shared/remote-runtime/openshell/openshell-recipe'
import {
  QUICK_COMMAND_TIMEOUT_MS,
  openShellEnv,
  resolveOpenShell,
  toStepFailure
} from './openshell-command-runner'

const CHUNK_ID = /^[A-Za-z0-9-]{1,128}$/
const SANDBOX_NOT_FOUND = /sandbox not found|requested entity was not found/i
// Statuses whose sandbox still exists; a suspended one keeps running because OpenShell cannot pause.
const LIVE_STATUSES = new Set(['running', 'suspended', 'suspend_failed', 'resume_failed'])

type OpenShellSandboxRef = {
  runtimeId: string
  sandboxName: string
  gateway: string
  workspaceName: string | null
}

function toSandboxRef(runtime: EphemeralVmRuntimeRecord): OpenShellSandboxRef | null {
  if (!runtime.recipe || !isOpenShellRecipe(runtime.recipe) || !LIVE_STATUSES.has(runtime.status)) {
    return null
  }
  const userData = runtime.recipeResult?.userData ?? {}
  const sandboxName = typeof userData.resourceId === 'string' ? userData.resourceId : ''
  if (!sandboxName) {
    return null
  }
  return {
    runtimeId: runtime.id,
    sandboxName,
    gateway: typeof userData.gateway === 'string' ? userData.gateway : '',
    workspaceName: runtime.workspaceName ?? null
  }
}

// Polls read this snapshot; the store file is re-read only after a runtime record changes.
let cachedSandboxes: { userDataPath: string; refs: OpenShellSandboxRef[] } | null = null
let stopWatchingRuntimes: (() => void) | null = null

function listOpenShellSandboxes(userDataPath: string): OpenShellSandboxRef[] {
  stopWatchingRuntimes ??= onEphemeralVmRuntimesChanged(() => {
    cachedSandboxes = null
  })
  if (cachedSandboxes?.userDataPath !== userDataPath) {
    const refs = listEphemeralVmRuntimes(userDataPath).flatMap((runtime) => {
      const ref = toSandboxRef(runtime)
      return ref ? [ref] : []
    })
    cachedSandboxes = { userDataPath, refs }
  }
  return cachedSandboxes.refs
}

async function runOpenShell(
  gateway: string,
  args: string[]
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const env = openShellEnv(gateway)
  const openshell = await resolveOpenShell(env, homedir())
  return runProcess({ program: openshell, args, env, timeoutMs: QUICK_COMMAND_TIMEOUT_MS })
}

export async function listOpenShellAccessRequests(
  userDataPath: string
): Promise<OpenShellAccessRequestList> {
  const sandboxes = listOpenShellSandboxes(userDataPath)
  const results = await Promise.all(
    sandboxes.map(async (sandbox) => {
      try {
        const result = await runOpenShell(sandbox.gateway, [
          'rule',
          'get',
          sandbox.sandboxName,
          '--status',
          'pending'
        ])
        if (result.code !== 0) {
          const error = (result.stderr || result.stdout).trim() || 'rule get failed'
          // Deleted outside Orca: nothing to review, and not worth a standing error.
          return SANDBOX_NOT_FOUND.test(error)
            ? { sandbox, rules: [], error: null, gone: true }
            : { sandbox, rules: [], error, gone: false }
        }
        const rules = parseOpenShellRuleChunks(result.stdout).filter(
          (rule) => rule.status === 'pending'
        )
        return { sandbox, rules, error: null, gone: false }
      } catch (error) {
        return { sandbox, rules: [], error: toStepFailure(error).error, gone: false }
      }
    })
  )
  return {
    hasSandboxes: results.some((result) => !result.gone),
    requests: results.flatMap((result) =>
      result.rules.length > 0
        ? [
            {
              runtimeId: result.sandbox.runtimeId,
              sandboxName: result.sandbox.sandboxName,
              workspaceName: result.sandbox.workspaceName,
              rules: result.rules
            }
          ]
        : []
    ),
    errors: results.flatMap((result) =>
      result.error ? [{ sandboxName: result.sandbox.sandboxName, error: result.error }] : []
    )
  }
}

export type OpenShellAccessDecision = {
  runtimeId: string
  chunkId: string
  decision: 'approve' | 'reject'
  reason?: string
}

export async function decideOpenShellAccessRequest(
  userDataPath: string,
  args: OpenShellAccessDecision
): Promise<{ ok: true } | { ok: false; error: string }> {
  const sandbox = listOpenShellSandboxes(userDataPath).find(
    (entry) => entry.runtimeId === args.runtimeId
  )
  if (!sandbox) {
    return { ok: false, error: 'That OpenShell sandbox is no longer running.' }
  }
  if (!CHUNK_ID.test(args.chunkId)) {
    return { ok: false, error: 'Invalid access request id.' }
  }
  const command =
    args.decision === 'approve'
      ? ['rule', 'approve', sandbox.sandboxName, '--chunk-id', args.chunkId]
      : [
          'rule',
          'reject',
          sandbox.sandboxName,
          '--chunk-id',
          args.chunkId,
          '--reason',
          (args.reason ?? '').trim() || 'Rejected in Orca.'
        ]
  try {
    const result = await runOpenShell(sandbox.gateway, command)
    return result.code === 0
      ? { ok: true }
      : { ok: false, error: (result.stderr || result.stdout).trim() || 'OpenShell refused.' }
  } catch (error) {
    return { ok: false, error: toStepFailure(error).error }
  }
}
