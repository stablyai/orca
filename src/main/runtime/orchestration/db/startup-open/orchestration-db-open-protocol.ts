export type OrchestrationDbOpenData = {
  path: string
}

export type OrchestrationDbOpenResult =
  | { ok: true; ms: number; existed: boolean }
  | { ok: false; error: string; code?: string }
