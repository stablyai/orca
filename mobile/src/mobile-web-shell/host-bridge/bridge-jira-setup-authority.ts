import { isJiraMobileSetup } from '../../../../src/shared/work-items/jira-mobile-setup'
import { translate } from '../../i18n/mobile-i18n'
import type { BridgeClientMessage } from '../bridge/protocol/bridge-envelope'
import { isDesktopBound, type BridgeVerdictHold } from './bridge-host-verdict-hold'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'

export const BRIDGE_JIRA_SETUP_GRANT = 'jiraSetupDestination'

function jiraSetupRefusalMessage(): string {
  return translate(
    'tasks.trackerAccount.destinationUnconfirmed',
    "Couldn't confirm which computer saves this account. Reconnect, then try again."
  )
}

export class BridgeJiraSetupRefusal extends Error {
  constructor() {
    super(jiraSetupRefusalMessage())
  }
}

export function bridgeJiraSetupRefusal(id: string): RpcResponse {
  return {
    id,
    ok: false,
    error: {
      code: 'jira_setup_destination_changed',
      message: jiraSetupRefusalMessage(),
      data: { jiraSetup: 'not-dispatched' }
    }
  }
}

export class BridgeJiraSetupAuthority {
  private issued: { authority: string; stamp: string } | null = null

  private published: string | null | undefined

  constructor(
    private readonly readAuthority: () => string | null,
    private connected: boolean
  ) {}

  setConnected(connected: boolean): void {
    this.connected = connected
    if (!connected) {
      this.revoke()
    }
  }

  publishIfChanged(publish: () => void): void {
    if (this.issue() !== this.published) {
      publish()
    }
  }

  stampForInit(): string | null {
    return (this.published = this.issue())
  }

  admitFrame(
    message: BridgeClientMessage,
    verdict: BridgeVerdictHold,
    reply: (id: string, answer: RpcResponse) => void
  ): boolean {
    if (!isDesktopBound(message) || !isJiraMobileSetup(message.method)) {
      return verdict.admit(message)
    }
    if (
      message.type === 'request' &&
      this.admits(message.envelope?.jiraSetupStamp) &&
      verdict.canDispatchImmediately()
    ) {
      return true
    }
    reply(message.id, bridgeJiraSetupRefusal(message.id))
    return false
  }

  revoke(): void {
    this.issued = null
  }

  private issue(): string | null {
    const authority = this.connected ? this.readAuthority() : null
    if (authority === null) {
      this.revoke()
      return null
    }
    if (this.issued?.authority !== authority) {
      this.issued = { authority, stamp: randomV4Uuid() }
    }
    return this.issued.stamp
  }

  admits(stamp: unknown): boolean {
    return (
      this.connected &&
      this.issued !== null &&
      this.issued.stamp === stamp &&
      this.issued.authority === this.readAuthority()
    )
  }
}
