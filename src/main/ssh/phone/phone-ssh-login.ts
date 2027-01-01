import { randomUUID } from 'node:crypto'
import {
  PHONE_SSH_APPROVAL_MS,
  PHONE_SSH_SESSION_MS,
  phoneSshPin
} from '#shared/rpc-contract/ssh/phone-ssh'
import type {
  PhoneSshControl,
  PhoneSshIdentity,
  PhoneSshOutput,
  PhoneSshProof,
  PhoneSshRun,
  PhoneSshView
} from '#shared/rpc-contract/ssh/phone-ssh'
import { PhoneSshProcessError, runPhoneSsh } from './phone-ssh-process'

const UNAVAILABLE = 'Phone SSH login is no longer available.'

type Phone = {
  id: string
  connection: string
  current: () => boolean
  onDisconnect: (cancel: () => void) => () => void
}

class Login {
  readonly id = randomUUID()
  readonly abort = new AbortController()
  private readonly start = Promise.withResolvers<PhoneSshIdentity | null>()
  private readonly ready = Promise.withResolvers<void>()
  private readonly decision = Promise.withResolvers<string | null>()
  private phone?: Phone
  private release?: () => void
  private proof?: PhoneSshProof
  private approved = false
  private expiresAt = Date.now() + PHONE_SSH_APPROVAL_MS
  private timer = setTimeout(() => this.stop(), PHONE_SSH_APPROVAL_MS)

  constructor(readonly request: PhoneSshRun) {}

  stop = (): void => {
    if (this.abort.signal.aborted) {
      return
    }
    clearTimeout(this.timer)
    this.abort.abort()
    this.start.resolve(null)
    this.ready.resolve()
    this.decision.resolve(null)
    this.release?.()
  }

  private requireLive(): number {
    const remainingMs = this.expiresAt - Date.now()
    if (this.abort.signal.aborted || remainingMs <= 0 || (this.phone && !this.phone.current())) {
      this.stop()
      throw new Error(UNAVAILABLE)
    }
    return remainingMs
  }

  private async sign(proof: PhoneSshProof): Promise<string> {
    this.requireLive()
    this.proof = proof
    this.ready.resolve()
    const signature = await this.decision.promise
    this.requireLive()
    if (!signature) {
      throw new Error(UNAVAILABLE)
    }
    return signature
  }

  async run(launch: typeof runPhoneSsh): Promise<PhoneSshOutput> {
    const identity = await this.start.promise
    this.requireLive()
    if (!identity) {
      throw new Error(UNAVAILABLE)
    }
    return await launch(identity, this.request.command, this.abort.signal, (proof) =>
      this.sign(proof)
    )
  }

  async control(phone: Phone, op: PhoneSshControl): Promise<PhoneSshView['login']> {
    if (this.phone && this.phone.connection !== phone.connection) {
      throw new Error(UNAVAILABLE)
    }
    this.requireLive()
    const { destination, agent, task } = this.request
    switch (op.action) {
      case 'read':
        break
      case 'stop':
        this.stop()
        return null
      case 'prepare':
        if (this.approved) {
          throw new Error(UNAVAILABLE)
        }
        if (
          op.identity.destination !== destination ||
          phoneSshPin(phone.id, op.identity) !== this.request.pin
        ) {
          this.stop()
          throw new Error(UNAVAILABLE)
        }
        // Reopening the drawer can rejoin this connection's pending exchange.
        if (!this.phone) {
          this.phone = phone
          this.release = phone.onDisconnect(this.stop)
          this.start.resolve(op.identity)
        }
        await this.ready.promise
        break
      case 'approve':
        if (!this.proof || this.approved) {
          throw new Error(UNAVAILABLE)
        }
        this.approved = true
        clearTimeout(this.timer)
        this.expiresAt = Date.now() + PHONE_SSH_SESSION_MS
        this.timer = setTimeout(this.stop, PHONE_SSH_SESSION_MS)
        this.decision.resolve(op.signature)
        break
    }
    const base = { destination, agent, task, id: this.id, remainingMs: this.requireLive() }
    if (this.approved) {
      return { ...base, phase: 'approved' }
    }
    if (this.proof) {
      return { ...base, phase: 'verify', proof: this.proof }
    }
    return { ...base, phase: 'waiting' }
  }
}

export class PhoneSshLogins {
  private login?: Login
  constructor(private readonly launch = runPhoneSsh) {}

  async run(request: PhoneSshRun, signal: AbortSignal): Promise<PhoneSshOutput> {
    if (this.login || signal.aborted) {
      throw new Error('A phone SSH login is already running or the request was cancelled.')
    }
    const login = new Login(request)
    this.login = login
    signal.addEventListener('abort', login.stop, { once: true })
    try {
      return await login.run(this.launch)
    } catch (error) {
      if (error instanceof PhoneSshProcessError) {
        throw error
      }
      throw new Error('Phone SSH failed or was cancelled. Check the remote state before retrying.')
    } finally {
      signal.removeEventListener('abort', login.stop)
      login.stop()
      this.login = undefined
    }
  }

  async control(phone: Phone, op: PhoneSshControl): Promise<PhoneSshView> {
    const login = this.login
    if (!phone.current()) {
      if (login?.request.phoneId === phone.id) {
        login.stop()
      }
      throw new Error(UNAVAILABLE)
    }
    if (!login || login.request.phoneId !== phone.id) {
      if (op.action === 'read') {
        return { phoneId: phone.id, login: null }
      }
      throw new Error(UNAVAILABLE)
    }
    if (op.action !== 'read' && login.id !== op.id) {
      throw new Error(UNAVAILABLE)
    }
    return { phoneId: phone.id, login: await login.control(phone, op) }
  }
}
