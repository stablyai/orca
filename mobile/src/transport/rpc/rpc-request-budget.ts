type RpcRequestBudgetOptions = {
  timeoutMs?: number
  budgetSpansConnect?: boolean
}

export type RpcRequestBudget = {
  startedAt: number
  timeoutMs?: number
  deadline: number | null
}

export const RPC_REQUEST_MIN_ACK_MS = 1_000

export function rpcRequestDeadline(method: string): Error & { code: 'request_timeout' } {
  return Object.assign(new Error(`Request timed out: ${method}`), {
    code: 'request_timeout' as const
  })
}

export function isRpcRequestDeadline(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'request_timeout'
}

export function openRpcRequestBudget(
  options?: RpcRequestBudgetOptions,
  now = Date.now()
): RpcRequestBudget {
  const timeoutMs = options?.timeoutMs
  return {
    startedAt: now,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    deadline: options?.budgetSpansConnect && timeoutMs !== undefined ? now + timeoutMs : null
  }
}

export function resolvePostConnectRequestTimeout(
  budget: RpcRequestBudget,
  fallbackMs: number,
  now = Date.now()
): number {
  if (budget.deadline === null) {
    return budget.timeoutMs ?? fallbackMs
  }
  return Math.max(
    Math.min(RPC_REQUEST_MIN_ACK_MS, budget.deadline - budget.startedAt),
    budget.deadline - now
  )
}
