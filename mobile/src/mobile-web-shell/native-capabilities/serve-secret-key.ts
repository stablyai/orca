import { waitForPromiseWithSignal } from '../../../../src/shared/concurrency/abort-signal-reason'
import { secretKeyError, secretKeyParams } from '../bridge/native-capabilities/bridge-secret-keys'
import { readStoredCustomKeys } from '../../terminal/key-input/terminal-custom-keys'
import {
  resolveCustomKeyInput,
  storeSecretKey
} from '../../terminal/key-input/terminal-secret-keys'
import { OrcaSecretKeys } from '../../../modules/orca-secret-keys/src'
import { terminalInputSend } from '../../terminal/host-operations/mobile-terminal-operations'
import { buildTerminalSendParams } from '../../terminal/input-delivery/terminal-send-request'
import {
  sameSecretKeyRoute,
  secretKeySendOptions,
  type SecretKeyRoute
} from '../../terminal/key-input/secret-key-route'

let sequence = 0
const TICKET_LIFETIME_MS = 10_000
const unavailable = { ok: false, code: 'ERR_AUTH_UNAVAILABLE' }
const cancelled = { ok: false, code: 'ERR_AUTH_CANCELLED' }
const failed = { ok: false, code: 'ERR_SEND_FAILED' }

// Keep the unlocked bytes in this document's native session until the page confirms its terminal.
export function createSecretKeySession(
  route: (executionHost: `runtime:${string}` | null) => Promise<SecretKeyRoute | null>,
  deviceToken: () => string | null,
  current: () => boolean
) {
  let pending:
    | {
        ticket: number
        id: string
        state: 'issued' | 'checking' | 'ready' | 'sending'
        validation: AbortController
        validate: () => Promise<boolean>
        send: () => Promise<{ ok: boolean }>
        timer: ReturnType<typeof setTimeout>
      }
    | undefined
  function clear() {
    if (pending) {
      clearTimeout(pending.timer)
      pending.validation.abort()
    }
    pending = undefined
  }

  async function serve(params: unknown) {
    if (!OrcaSecretKeys || !current()) {
      return unavailable
    }
    const request = secretKeyParams.parse(params)
    try {
      if (request.action === 'available') {
        return OrcaSecretKeys.canAuthenticate() ? { ok: true } : unavailable
      }
      if ('ticket' in request) {
        const entry = pending
        if (!entry || request.ticket !== entry.ticket) {
          return cancelled
        }
        if (request.action === 'cancel') {
          clear()
          return { ok: true }
        }
        if (request.action === 'validate') {
          if (entry.state !== 'issued') {
            return cancelled
          }
          entry.state = 'checking'
          try {
            const valid = await waitForPromiseWithSignal(entry.validate(), entry.validation.signal)
            if (!valid || pending !== entry) {
              return cancelled
            }
            entry.state = 'ready'
            return { ok: true }
          } catch (error) {
            if (entry.validation.signal.aborted) {
              return cancelled
            }
            throw error
          } finally {
            if (pending === entry && entry.state === 'checking') {
              clear()
            }
          }
        }
        if (entry.state !== 'ready') {
          return cancelled
        }
        entry.state = 'sending'
        try {
          return await entry.send()
        } finally {
          if (pending === entry) {
            clear()
          }
        }
      }
      const keys = await readStoredCustomKeys()
      const key = keys.find((item) => item.id === request.id)
      if (!current()) {
        return cancelled
      }
      if (request.action !== 'authorize') {
        if (key) {
          return unavailable
        }
        if (request.action === 'delete') {
          if (pending?.id === request.id) {
            clear()
          }
          await OrcaSecretKeys.deleteSecret(request.id)
        } else {
          await storeSecretKey(request.id, request.label, request.value)
        }
        return { ok: true }
      }
      if (!key?.secret) {
        return { ok: false, code: 'ERR_SECRET_MISSING' }
      }
      const target = await route(request.executionHost)
      if (!target?.name.trim() || !current()) {
        return cancelled
      }
      const { client, name } = target
      const generation = client.getGeneration?.()
      const connected = client.getLastConnectedAt()
      const token = deviceToken()
      const valid = () =>
        current() &&
        target.installationCurrent?.() !== false &&
        deviceToken() === token &&
        client.getState() === 'connected' &&
        client.getGeneration?.() === generation &&
        client.getLastConnectedAt() === connected
      if (!valid()) {
        return cancelled
      }
      const { bytes } = await resolveCustomKeyInput(key, name)
      if (!valid()) {
        return cancelled
      }
      clear()
      const ticket = ++sequence
      const expires = Date.now() + TICKET_LIFETIME_MS
      const canSend = () => pending?.ticket === ticket && valid() && Date.now() < expires
      const validate = async () => {
        const stored = (await readStoredCustomKeys()).some(
          (item) => item.id === key.id && item.secret
        )
        const destination = await route(request.executionHost)
        return stored && sameSecretKeyRoute(target, destination) && canSend()
      }
      const send = async () => {
        if (!canSend()) {
          return cancelled
        }
        let cancelledBeforeWrite = false
        try {
          const reply = await terminalInputSend.request(
            client,
            {
              ...buildTerminalSendParams({
                terminal: request.terminal,
                text: bytes,
                enter: false,
                deviceToken: token
              }),
              requireWriteSettlement: true
            },
            {
              ...secretKeySendOptions(target),
              beforeSend: () => {
                if (!canSend()) {
                  cancelledBeforeWrite = true
                  throw new Error('Secret key session expired')
                }
              }
            }
          )
          return terminalInputSend.interpret(reply) === true ? { ok: true } : failed
        } catch {
          return cancelledBeforeWrite ? cancelled : failed
        }
      }
      pending = {
        ticket,
        id: key.id,
        state: 'issued',
        validation: new AbortController(),
        validate,
        send,
        timer: setTimeout(clear, TICKET_LIFETIME_MS)
      }
      return { ok: true, ticket }
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : null
      return { ok: false, code: secretKeyError.safeParse(code).data ?? 'ERR_SECRET_FAILED' }
    }
  }
  return { serve, dispose: clear }
}
