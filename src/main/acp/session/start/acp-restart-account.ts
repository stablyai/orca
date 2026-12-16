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
