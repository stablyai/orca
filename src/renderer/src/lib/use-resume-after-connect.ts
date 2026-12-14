import { useEffect } from 'react'
import type { BotRef } from './bot-hosts'
import type { HttpLinkDestination } from './browser/navigation/http-link-routing'
import type { ConnectorBrowser } from './connector-page-browser-policy'
import {
  connectAnotherAccount,
  startConnectorConnect,
  useConnectorConnect,
  type ConnectorConnectView
} from './connector-connect-state'
import { takeConnectorResume } from './connector-connect-store'
import type { BotSlackResult } from '../../../shared/connector-bot-slack-contract'
import type { ConnectorConnectSource } from '../../../shared/connectors/connector-cloud-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { ConnectorConnectRedeem } from '../../../../cloud/packages/connector-contract/src/connect-messages'

/**
 * A setup surface's sign-in trip: `start` and `anotherAccount` run it as `owner`, `onStepAside` runs
 * when its page opens in Orca's browser (behind the surface), and `onLinked` runs once when that trip,
 * and no other, links, so the surface carries on without a second click.
 */
export function useResumeAfterConnect(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  {
    owner,
    onLinked,
    onStepAside,
    away = false
  }: {
    owner: string
    onLinked: (link: ConnectorConnectRedeem) => void
    onStepAside?: () => void
    /** Stepped aside: carries on once back in view (coming back may mount the surface anew). */
    away?: boolean
  }
): {
  connect: ConnectorConnectView
  start: (options?: {
    switchAccount?: boolean
    bot?: BotRef
    destination?: ConnectorBrowser
  }) => Promise<void>
  anotherAccount: (unlink: () => Promise<BotSlackResult<undefined>>, bot?: BotRef) => Promise<void>
} {
  const connect = useConnectorConnect(hostId, source)
  useEffect(() => {
    if (!away && connect.status === 'linked' && takeConnectorResume(hostId, source, owner)) {
      onLinked(connect.link)
    }
  })
  const onOpened = (destination: HttpLinkDestination): void => {
    if (destination === 'orca-browser') {
      onStepAside?.()
    }
  }
  return {
    connect,
    start: (options = {}) => startConnectorConnect(hostId, source, { ...options, owner, onOpened }),
    anotherAccount: (unlink, bot) =>
      connectAnotherAccount(hostId, source, unlink, { bot, owner, onOpened })
  }
}
