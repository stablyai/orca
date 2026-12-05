// The teammate's side of the shares routes on Orca Cloud: the agents shared with this account, an
// accept for one, and a message held for a host that is away.
import {
  ConnectorShareAcceptSchema,
  ConnectorShareDeclineSchema,
  ConnectorShareHoldSchema,
  ConnectorSharesMineSchema,
  sharePath,
  type ConnectorShareAcceptRequest,
  type ConnectorShareHoldRequest
} from '../../../shared/connector-share-contract'
import { CONNECTOR_PATHS } from '../../../shared/connectors/connector-cloud-paths'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'

/** One accepted share's device, whose offer from the host the next share-list read waits for. */
export type SharedBotOfferWait = { shareId: string; devicePublicKey: string }

// Past the cloud's 15 s hold, so its answer, not this side's timeout, ends the wait.
const OFFER_WAIT_TIMEOUT_MS = 25_000

function minePath(wait: SharedBotOfferWait | undefined): string {
  const path = `${CONNECTOR_PATHS.shares}/mine`
  if (!wait) {
    return path
  }
  const query = new URLSearchParams({ waitShare: wait.shareId, device: wait.devicePublicKey })
  return `${path}?${query.toString()}`
}

export function sharedBotsCloud(cloud: Pick<ConnectorCloud, 'call' | 'readShares'>) {
  return {
    /** With `wait`, the cloud holds the answer until the host's offer to that device is on the share
     *  (up to its cap); an older cloud ignores it and answers at once. */
    mine: (wait?: SharedBotOfferWait) =>
      cloud.readShares(
        minePath(wait),
        ConnectorSharesMineSchema,
        wait ? { timeoutMs: OFFER_WAIT_TIMEOUT_MS } : {}
      ),
    accept: (shareId: string, request: ConnectorShareAcceptRequest) =>
      cloud.call(sharePath(shareId, 'accept'), request, ConnectorShareAcceptSchema),
    decline: (shareId: string) =>
      cloud.call(sharePath(shareId, 'decline'), { v: 1 }, ConnectorShareDeclineSchema),
    hold: (shareId: string, request: ConnectorShareHoldRequest) =>
      cloud.call(sharePath(shareId, 'messages'), request, ConnectorShareHoldSchema)
  }
}

export type SharedBotsCloud = ReturnType<typeof sharedBotsCloud>

/** Whether the signed-in account's Orca Cloud takes shares; null until it answers. Another account
 *  starts unknown, so it never keeps the last account's answer through a failed read. */
export class CloudSharesSupport {
  value: boolean | null = null
  private readAs: string | null = null
  // Bumped on every account transition so an A -> null -> A switch still fences an earlier read.
  private generation = 0

  constructor(private readonly account: () => string | null) {}

  /** Drops another account's answer once a different account (or none) is signed in, at once, even
   *  while a read made as the last one is still out; `forgot` hears when one was dropped. */
  forgetIfSwitched(forgot: () => void): void {
    const account = this.account()
    if (account === this.readAs) {
      return
    }
    this.readAs = account
    this.generation += 1
    const known = this.value
    this.value = null
    if (known !== null) {
      forgot()
    }
  }

  /** Reads the shares route as the signed-in account; null when there is no cloud, or the answer
   *  came back after another account (or none) signed in, so it is no one's to apply. */
  async read(cloud: SharedBotsCloud | null, forgot: () => void, wait?: SharedBotOfferWait) {
    this.forgetIfSwitched(forgot)
    const account = this.readAs
    const generation = this.generation
    const answer = cloud ? await cloud.mine(wait) : null
    if (this.account() !== account || this.generation !== generation) {
      return null
    }
    this.value = sharesSupported(answer, this.value)
    return answer
  }

  /** The account's shares an answer gives: its list; none once refused as signed out with no account
   *  signed in; null (keep what is kept) for anything else, a fenced or quitting connector's same
   *  refusal while the account stays, or any error or no answer. */
  sharesIn(answer: Awaited<ReturnType<SharedBotsCloud['mine']>> | null) {
    if (answer?.ok) {
      return answer.value.shares
    }
    return answer?.error === 'signed_out' && this.account() === null ? [] : null
  }
}

/** A shares answer says the cloud takes shares; a 404 (an older cloud), a sign-out or no cloud says it
 *  doesn't; anything else (no answer, a 5xx) leaves what was known. */
export function sharesSupported(
  answer: Awaited<ReturnType<SharedBotsCloud['mine']>> | null,
  known: boolean | null
): boolean | null {
  if (!answer || answer.ok) {
    return answer !== null
  }
  return answer.error === 'signed_out' || answer.status === 404 ? false : known
}
