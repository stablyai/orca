import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  launchAccountFencedError,
  launchPreparationFailure
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

export function sharedLaunchAccountKey(launch: AcpStructuredLaunch): string | undefined {
  const { launchAccount: account } = launch.spec
  const prepared = launch.preparedAccount
  const foreign = prepared !== undefined && 'foreign' in prepared
  const login = prepared && !('foreign' in prepared) ? prepared : undefined
  return account?.usedBy?.(launch) === false || foreign
    ? undefined
    : (login?.key ?? account?.current() ?? undefined)
}

export function restartSpawnGuard(
  { restartAccountCurrent }: Pick<StructuredAgentSessionAcquireInput, 'restartAccountCurrent'>,
  launch: AcpStructuredLaunch
) {
  if (!restartAccountCurrent) {
    return undefined
  }
  let resolved = launch
  return (prepared?: AcpStructuredLaunch['preparedAccount']) => {
    if (prepared) {
      resolved = { ...launch, preparedAccount: prepared }
    }
    const key = sharedLaunchAccountKey(resolved)
    if (key === '?') {
      throw launchPreparationFailure(new Error('Cannot verify the restart login'))
    }
    if (!restartAccountCurrent(key, resolved.antigravityChatAuth?.method === 'gemini-api-key')) {
      throw launchAccountFencedError()
    }
  }
}

export function restartPreparationGuard({
  restartAccountCurrent
}: Pick<StructuredAgentSessionAcquireInput, 'restartAccountCurrent'>) {
  if (!restartAccountCurrent) {
    return undefined
  }
  return (launch: AcpStructuredLaunch, prepared: boolean) => {
    if (prepared) {
      restartSpawnGuard({ restartAccountCurrent }, launch)?.()
    } else if (
      !restartAccountCurrent(undefined, launch.antigravityChatAuth?.method === 'gemini-api-key')
    ) {
      throw launchAccountFencedError()
    }
  }
}

/** A restart's account check needs the login a reattached agent launched on. */
export const restartKeptAccount = (
  { restartAccountCurrent }: Pick<StructuredAgentSessionAcquireInput, 'restartAccountCurrent'>,
  relayed: { keptAccountKey?: string } | null
): { accountKey?: string } =>
  restartAccountCurrent && relayed?.keptAccountKey !== undefined
    ? { accountKey: relayed.keptAccountKey }
    : {}

const ACCOUNT_NOTE = ' account='

/** The kept agent's launch note also names the login it launched on. */
export const withAccountNote = (note: string, key: string | undefined): string =>
  `${note}${ACCOUNT_NOTE}${JSON.stringify(key ?? null)}`

/** `?`: a note from a build that didn't say, so its login is unknown. */
export function splitAccountNote(note: string | undefined): {
  note: string | undefined
  key: string | undefined
} {
  const at = note?.lastIndexOf(ACCOUNT_NOTE) ?? -1
  if (note === undefined || at === -1) {
    return { note, key: '?' }
  }
  let key: unknown
  try {
    key = JSON.parse(note.slice(at + ACCOUNT_NOTE.length))
  } catch {
    key = '?'
  }
  return {
    note: note.slice(0, at),
    key: key === null ? undefined : typeof key === 'string' ? key : '?'
  }
}
