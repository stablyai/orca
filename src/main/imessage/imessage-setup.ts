import { randomBytes, randomUUID } from 'node:crypto'
import type { IMessageAction } from '../../shared/rpc-contract/bots-connector-setup-params'
import type { IMessageSetupView } from '../../shared/connector-imessage-contract'
import type { messagesAccounts } from './imessage-permissions'
import type { Claim, Evidence, Probe, Setup } from './imessage-transport'
import { canonicalPeer, receivingAddresses } from '../../shared/imessage-address'

type Deps = {
  probe: (command: Probe) => Promise<Evidence>
  accounts: typeof messagesAccounts
  open: (setup: Setup) => Promise<unknown>
  now: () => number
}
type Challenge = { token: string; target: Setup; claim: Claim; destinations: string[] }

export function createIMessageSetup({ probe, accounts, open, now }: Deps) {
  let pending: Challenge | undefined
  let busy = false
  async function run(action: IMessageAction): Promise<IMessageSetupView> {
    const { botId } = action
    if (action.action === 'poll' || action.action === 'cancel') {
      const current = pending
      if (!current || current.token !== action.token || current.target.botId !== botId) {
        return { step: 'expired' }
      }
      const { claim, target } = current
      const alive = () => now() >= claim.issued && now() - claim.issued < 300_000
      if (!alive() || action.action === 'cancel') {
        pending = undefined
        return { step: 'expired' }
      }
      const result = await probe({
        kind: 'probe',
        target: { ...target, destinations: current.destinations },
        claim
      })
      if (pending !== current) {
        return { step: 'expired' }
      }
      if (!alive() || result.invalidated) {
        pending = undefined
        return { step: 'expired' }
      }
      if (!result.matched || !result.chatGuid) {
        if ((result.attempts ?? 0) < 5) {
          return { step: 'waiting' }
        }
        pending = undefined
        return { step: 'expired' }
      }
      const { automation, accounts: verified } = await accounts(false)
      if (pending !== current) {
        return { step: 'expired' }
      }
      if (automation === 'closed' && alive()) {
        return { step: 'claim', token: current.token, code: claim.code, closed: true }
      }
      pending = undefined
      if (
        !alive() ||
        !verified.some((a) => a.id === target.accountId && a.address === target.dedicatedAccount)
      ) {
        return { step: 'expired' }
      }
      await open({ ...target, chatGuid: result.chatGuid })
      return { step: 'connected' }
    }
    const { automation, accounts: available, aliases } = await accounts(action.action === 'allow')
    const snapshot = await probe({ kind: 'probe' }).catch(() => null)
    const access = {
      automation,
      readable: Boolean(snapshot),
      addresses: available.map((a) => a.address)
    }
    if (action.action !== 'connect' || !snapshot) {
      return { step: 'access', access }
    }
    const account = available.find((a) => a.address === action.login)
    if (!account) {
      return { step: 'access', access }
    }
    pending = undefined
    const address = action.owner === undefined ? account.address : canonicalPeer(action.owner)
    if (!address || (action.owner !== undefined && available.some((a) => a.address === address))) {
      throw new Error('IMESSAGE_OWNER')
    }
    const target = { address, accountId: account.id, botId, chatGuid: '' }
    if (action.owner !== undefined) {
      const code = randomBytes(5).toString('hex').toUpperCase()
      const token = randomUUID()
      pending = {
        token,
        destinations: receivingAddresses(account.address, aliases),
        target: { ...target, dedicatedAccount: account.address },
        claim: { file: snapshot.file, baseline: snapshot.high, issued: now(), code }
      }
      return { step: 'claim', token, code }
    }
    const { chatGuid } = await probe({ kind: 'probe', target })
    if (!chatGuid) {
      return { step: 'missing-chat' }
    }
    await open({ ...target, chatGuid })
    return { step: 'connected' }
  }
  return async (action: IMessageAction): Promise<IMessageSetupView> => {
    if (action.action === 'disconnect') {
      if (pending?.target.botId === action.botId) {
        pending = undefined
      }
      return { step: 'expired' }
    }
    if (action.action === 'cancel') {
      return run(action)
    }
    if (busy) {
      throw new Error('IMESSAGE_BUSY')
    }
    busy = true
    try {
      return await run(action)
    } finally {
      busy = false
    }
  }
}
