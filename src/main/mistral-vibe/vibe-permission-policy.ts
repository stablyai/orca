import {
  vibeObject,
  type VibeRequest
} from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'

export const VIBE_PERMISSION_POLICIES = {
  ask: 'ask',
  'accept-edits': 'accept-edits',
  auto: 'smart-approve',
  'full-access': 'auto-approve'
} as const

type Policy = (typeof VIBE_PERMISSION_POLICIES)[keyof typeof VIBE_PERMISSION_POLICIES]

function isPolicy(value: unknown): value is Policy {
  return Object.values(VIBE_PERMISSION_POLICIES).some((policy) => policy === value)
}

export function effectiveVibePolicy(runtime: unknown): Policy | undefined {
  if (!runtime || typeof runtime !== 'object' || !('activeApprovalPolicy' in runtime)) {
    return undefined
  }
  const active = runtime.activeApprovalPolicy
  const name = active && typeof active === 'object' && 'name' in active ? active.name : undefined
  return isPolicy(name) &&
    'approvalPolicies' in runtime &&
    Array.isArray(runtime.approvalPolicies) &&
    runtime.approvalPolicies.some(
      (policy: unknown) =>
        policy && typeof policy === 'object' && 'name' in policy && policy.name === name
    ) &&
    'bypassToolPermissions' in runtime &&
    runtime.bypassToolPermissions === (name === 'auto-approve')
    ? name
    : undefined
}

function unconfirmed(requested?: Policy, runtime?: unknown): Error {
  if (
    requested &&
    requested !== 'auto-approve' &&
    runtime &&
    typeof runtime === 'object' &&
    'bypassToolPermissions' in runtime &&
    runtime.bypassToolPermissions === true
  ) {
    return new Error(
      `Vibe bypasses tool permissions with ${requested} selected. Check bypass_tool_permissions in your Vibe settings before sending a message.`
    )
  }
  return new Error(
    'Vibe could not confirm the selected tool permissions. Check the approval policy and bypass_tool_permissions in your Vibe settings.'
  )
}

const WORK_REQUESTS = new Set([
  'turn/start',
  'turn/steer',
  'turn/retry',
  'session/turn/enqueue',
  'session/turn/queue/steer',
  'session/turn/queue/resume',
  'session/compact'
])

export class VibePermissionPolicy {
  private selection: { policy: Policy; applied: boolean } = { policy: 'ask', applied: true }

  private reported?: string
  constructor(
    private readonly sessionId: () => unknown,
    private readonly report: (mode: string) => void
  ) {}

  observe(runtime: unknown): Policy | '' {
    const mode = this.current(runtime)
    if (mode !== this.reported) {
      this.reported = mode
      this.report(mode)
    }
    return mode
  }

  private current(runtime: unknown): Policy | '' {
    const policy = effectiveVibePolicy(runtime)
    return this.selection.applied && policy === this.selection.policy ? policy : ''
  }

  async request(
    send: VibeRequest,
    method: string,
    params: unknown,
    options?: { timeoutMs?: number | null }
  ): Promise<unknown> {
    const sessionId = this.sessionId()
    if (method === 'session/start' || method === 'session/resume') {
      this.selection = { policy: 'ask', applied: true }
      this.reported = undefined
    }
    if (method === 'session/approvalPolicy/update') {
      const { approvalPolicy, sessionId: target } = vibeObject(params)
      if (!sessionId || target !== sessionId || !isPolicy(approvalPolicy)) {
        throw unconfirmed()
      }
      const selection = { policy: approvalPolicy, applied: false }
      this.selection = selection
      this.observe(undefined)
      try {
        const reply = vibeObject(await send(method, params, options))
        if (
          selection !== this.selection ||
          reply.status !== 'applied' ||
          effectiveVibePolicy(reply.runtime) !== approvalPolicy
        ) {
          throw unconfirmed(approvalPolicy, reply.runtime)
        }
        selection.applied = true
        this.observe(reply.runtime)
        return reply
      } finally {
        if (selection === this.selection && !selection.applied) {
          this.observe(undefined)
        }
      }
    }
    if (
      WORK_REQUESTS.has(method) ||
      (method === 'goal/set' && vibeObject(params).status !== 'paused')
    ) {
      const selection = this.selection
      if (!sessionId || vibeObject(params).sessionId !== sessionId || !selection.applied) {
        throw unconfirmed()
      }
      try {
        const reply = vibeObject(await send('runtime/read', { sessionId }, options))
        const confirmed = selection === this.selection && this.observe(reply.runtime)
        if (!confirmed || selection !== this.selection) {
          throw unconfirmed(this.selection.policy, reply.runtime)
        }
      } catch (error) {
        if (selection === this.selection) {
          this.observe(undefined)
        }
        throw error
      }
    }
    return send(method, params, options)
  }
}
