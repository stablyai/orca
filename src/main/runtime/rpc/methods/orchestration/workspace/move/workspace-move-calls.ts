import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { callRemoteOwnedServer } from '../../../../../orchestration/federation/remote-owned/remote-owned-calls'
import type { ArchiveHost } from '../../worker/move/session-archive-relay'

/** Runs one half of a workspace move on its host: in process here, else over the Run's link. */
export async function onHost<T>(
  runtime: OrcaRuntimeService,
  host: ArchiveHost,
  call: { method: string; params: unknown; timeoutMs: number; here: () => Promise<T> }
): Promise<T> {
  if (host.kind === 'here') {
    return call.here()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the answer shape is fixed by the method's own handler in this folder.
  return (await callRemoteOwnedServer(runtime, host.link, {
    method: call.method,
    params: call.params,
    timeoutMs: call.timeoutMs,
    whileLink: ['open']
  })) as T
}

export function optional<K extends string>(
  key: K,
  value: string | null | undefined
): Partial<Record<K, string>> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one key, set only with a value.
  return (value ? { [key]: value } : {}) as Partial<Record<K, string>>
}

export function messageOf(error: unknown): string {
  return errorMessage(error)
}
