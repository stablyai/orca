import * as SecureStore from 'expo-secure-store'
import { z } from 'zod'
import {
  PHONE_SSH_APPROVAL_MS,
  PhoneSshDestination,
  PhoneSshView,
  type PhoneSshControl
} from '#shared/rpc-contract/ssh/phone-ssh'
import type { EnrolledPhone, PhoneSigner } from '../../modules/orca-phone-ssh/src'
import { translate } from '../i18n/mobile-i18n'
import { defineRpcOperation, runRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

const operation = defineRpcOperation({
  name: 'phoneSsh.control',
  method: 'phoneSsh.control',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('phone-login', PhoneSshView)
})

const decisions = z
  .array(
    z.object({
      at: z.number().int().positive(),
      decision: z.enum(['approved', 'denied', 'ended', 'cancelled'])
    })
  )
  .max(12)
type Decisions = z.infer<typeof decisions>
type Login = NonNullable<PhoneSshView['login']> & { expiresAt: number }
export type PhoneLoginState = {
  identity: EnrolledPhone | null
  login: Login | null
  history: Decisions
}

function challenge(identity: EnrolledPhone, login: Extract<Login, { phase: 'verify' }>) {
  return {
    ...login.proof,
    destination: login.destination,
    publicKey: identity.publicKey,
    expiresAt: login.expiresAt
  }
}

// A socket cutover invalidates the displayed request, including while Face ID is up.
export class PhoneSshSession {
  private readonly binding: string
  private readonly transcript: string | null | undefined
  private readonly historyKey: string
  private readonly abort = new AbortController()

  constructor(
    private readonly client: RpcClient,
    desktopKey: string,
    readonly phoneId: string,
    private readonly signer: PhoneSigner
  ) {
    this.binding = desktopKey + '.' + phoneId
    this.transcript = client.getTranscriptHashB64?.()
    this.historyKey = 'orca.phone-ssh.decisions.' + phoneId
  }

  close(): void {
    this.abort.abort()
  }

  private assertCurrent = (): void => {
    if (
      this.abort.signal.aborted ||
      !this.transcript ||
      this.client.getTranscriptHashB64?.() !== this.transcript ||
      this.client.getAuthenticatedDeviceKeyId?.() !== this.phoneId
    ) {
      throw new Error('Phone SSH pairing changed.')
    }
  }

  private async send(op: PhoneSshControl): Promise<Login | null> {
    this.assertCurrent()
    const result = await runRpcOperation(this.client, operation, op, {
      signal: this.abort.signal,
      failWhenDisconnected: true,
      timeoutMs: op.action === 'prepare' ? PHONE_SSH_APPROVAL_MS : 20_000,
      beforeSend: this.assertCurrent
    })
    this.assertCurrent()
    if (result.phoneId !== this.phoneId) {
      throw new Error('Phone SSH device changed.')
    }
    // The desktop enforces the real deadline. Face ID and the sheet use the phone's clock.
    const { login } = result
    return login && { ...login, expiresAt: Date.now() + login.remainingMs }
  }

  private async history(): Promise<Decisions> {
    const saved = await SecureStore.getItemAsync(this.historyKey)
    if (!saved) {
      return []
    }
    if (saved.length > 1024) {
      throw new Error('Invalid decision history.')
    }
    return decisions.parse(JSON.parse(saved))
  }

  private async record(decision: Decisions[number]['decision']): Promise<Decisions> {
    const next = [{ at: Date.now(), decision }, ...(await this.history())].slice(0, 12)
    await SecureStore.setItemAsync(this.historyKey, JSON.stringify(next), {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
    })
    return next
  }

  async enroll(destination: string, key: string): Promise<PhoneLoginState> {
    const [algorithm, hostKey] = key.trim().split(/\s+/)
    if (
      algorithm !== 'ssh-ed25519' ||
      hostKey?.length !== 68 ||
      !PhoneSshDestination.safeParse(destination).success
    ) {
      throw new Error('Invalid SSH destination or host key.')
    }
    this.assertCurrent()
    const identity = await this.signer.enroll(this.binding, destination, hostKey)
    return { identity, login: null, history: await this.history() }
  }

  async remove(): Promise<PhoneLoginState> {
    await this.signer.remove(this.binding)
    await SecureStore.deleteItemAsync(this.historyKey)
    return { identity: null, login: null, history: [] }
  }

  async read(): Promise<PhoneLoginState> {
    const identity = await this.signer.load(this.binding)
    const history = await this.history()
    let login = await this.send({ action: 'read' })
    if (!login || login.phase === 'approved') {
      return { identity, login, history }
    }
    if (!identity || login.destination !== identity.destination) {
      // A pairing is never enough to offer a signature for a new target.
      return { identity, login: { ...login, phase: 'waiting' }, history }
    }
    const { id } = login
    try {
      if (login.phase === 'waiting') {
        const { destination, publicKey, hostKey } = identity
        login = await this.send({
          action: 'prepare',
          id,
          identity: { destination, publicKey, hostKey }
        })
      }
      if (
        login?.id !== id ||
        login.phase !== 'verify' ||
        login.destination !== identity.destination
      ) {
        throw new Error('SSH verification failed.')
      }
      await this.signer.verify(this.binding, challenge(identity, login))
      this.assertCurrent()
      return { identity, login, history }
    } catch (error) {
      await this.send({ action: 'stop', id }).catch(() => {})
      throw error
    }
  }

  async stop(login: Login, identity: EnrolledPhone | null): Promise<PhoneLoginState> {
    await this.send({ action: 'stop', id: login.id })
    return {
      identity,
      login: null,
      history: await this.record(login.phase === 'approved' ? 'ended' : 'denied')
    }
  }

  async approve(login: Login, identity: EnrolledPhone): Promise<PhoneLoginState> {
    if (login.phase !== 'verify' || login.destination !== identity.destination) {
      throw new Error('SSH verification required.')
    }
    const { id } = login
    let signature: string
    try {
      const current = await this.send({ action: 'read' })
      if (
        current?.phase !== 'verify' ||
        current.id !== id ||
        current.proof.session !== login.proof.session ||
        current.proof.hostSignature !== login.proof.hostSignature ||
        current.proof.hostbound !== login.proof.hostbound ||
        current.destination !== login.destination ||
        current.agent !== login.agent ||
        current.task !== login.task
      ) {
        throw new Error('SSH login changed.')
      }
      const request = challenge(identity, login)
      request.expiresAt = Math.min(request.expiresAt, current.expiresAt)
      const reason = translate('phoneSsh.reason', 'Approve one SSH login to {{destination}}', {
        destination: identity.destination
      })
      signature = await this.signer.approve(this.binding, request, reason)
      this.assertCurrent()
    } catch (error) {
      await this.send({ action: 'stop', id }).catch(() => {})
      await this.record('cancelled')
      throw error
    }
    const history = await this.record('approved')
    const approved = await this.send({ action: 'approve', id, signature })
    if (
      approved?.id !== id ||
      approved.phase !== 'approved' ||
      approved.destination !== identity.destination
    ) {
      throw new Error('Unconfirmed SSH approval.')
    }
    return { identity, login: approved, history }
  }
}
