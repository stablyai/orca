import type { HostLogin } from '#shared/orchestration/hosts/host-registry-contract'
import type { HostFactsRuntime } from './host-facts'

const LOGINS_TIMEOUT_MS = 5_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** The logins in an `accounts.identities` answer: agent and comparable key, nothing else. */
export function parseHostLogins(answer: unknown): HostLogin[] | null {
  if (!isRecord(answer) || !Array.isArray(answer.identities)) {
    return null
  }
  return answer.identities.flatMap((identity: unknown) =>
    isRecord(identity) && typeof identity.agent === 'string' && typeof identity.key === 'string'
      ? [{ agent: identity.agent, key: identity.key }]
      : []
  )
}

/** Which agent logins a paired host reports, or null when it cannot say (an older build). */
export async function readHostLogins(
  runtime: HostFactsRuntime,
  environmentId: string
): Promise<HostLogin[] | null> {
  try {
    return parseHostLogins(
      await runtime.parts.orchestration.callOrchestrationWorkerServer(
        environmentId,
        'accounts.identities',
        {},
        LOGINS_TIMEOUT_MS
      )
    )
  } catch {
    return null
  }
}

type LocalLoginsReader = () => Promise<unknown>

let localReader: LocalLoginsReader | null = null

/** Installed by the accounts side: this coordinator's own logins, as `accounts.identities` answers. */
export function installLocalAccountIdentities(reader: LocalLoginsReader): void {
  localReader = reader
}

/** This coordinator's logins, or null when no reader is installed or it failed. */
export async function readLocalLogins(): Promise<HostLogin[] | null> {
  if (!localReader) {
    return null
  }
  try {
    return parseHostLogins(await localReader())
  } catch {
    return null
  }
}
