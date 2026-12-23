import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'

/** Names one execution host as the phone reaches it: the paired host, or a server it relays. */
export function hostBotsKey(
  pairedHostId: string,
  executionHostId: string = LOCAL_EXECUTION_HOST_ID
): string {
  return `${pairedHostId}\n${executionHostId}`
}

/** The paired host a `hostBotsKey` names; a bare id (one paired computer's own screen) is undefined. */
export function pairedHostIdOfBotsKey(key: string): string | undefined {
  const newline = key.indexOf('\n')
  return newline === -1 ? undefined : key.slice(0, newline)
}
