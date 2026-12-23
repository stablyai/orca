import { receivingAddresses } from '../../shared/imessage-address'
import { createIMessageDiagnostics } from './imessage-diagnostics'
import { randomUUID } from 'node:crypto'
import type { IMessageCard, IMessageProblem } from '../../shared/connector-imessage-contract'
import type { IMessageManagement } from '../../shared/rpc-contract/bots-connector-setup-params'
import type { messagesAccounts } from './imessage-permissions'
import type { Binding, Transport } from './imessage-transport'
import { createIMessageBridge, type BridgeDeps } from './imessage-bridge'

type Deps = BridgeDeps & {
  accounts: typeof messagesAccounts
  readable: () => Promise<boolean>
  changed: () => void
  openMessages: (recipient?: string) => Promise<void>
}

function isProblem(value: unknown): value is IMessageProblem {
  return value === 'account' || value === 'database' || value === 'chat' || value === 'not-ready'
}

export function createIMessageSession(initial: Binding, deps: Deps) {
  const diagnostics = createIMessageDiagnostics(deps.now)
  let binding = initial
  // Action tokens rotate on resume. Journal and conversation IDs live until removal.
  let actionToken = randomUUID()
  let status: IMessageCard['status'] | IMessageProblem = binding.pause ? 'paused' : 'connected'
  let bridge: ReturnType<typeof createIMessageBridge> | undefined
  let stopped = false
  let changing: ReturnType<typeof update> | undefined
  let destinations: string[] = []
  let checked = 0
  let interval = 60000
  let interruptedBefore = false
  let awaitingSend = false
  let failures = 0
  let retryAt = 0
  let revision = 0
  const state = (machineName: string): IMessageCard => ({
    address: binding.address,
    dedicated: binding.dedicated,
    botId: binding.botId,
    generation: actionToken,
    deliveryUnknown: binding.deliveryUnknown,
    status: isProblem(status) ? 'paused' : status,
    problem: isProblem(status) ? status : undefined,
    machineName
  })
  function fence() {
    revision++
    bridge?.stop()
    bridge = undefined
  }
  function publish(next: typeof status) {
    if (status !== next) {
      status = next
      deps.changed()
    }
  }
  function interrupted(reason: typeof status) {
    if (reason === 'connected' || reason === 'paused') {
      return
    }
    diagnostics.record(reason)
    checked = deps.now()
    interval = !interruptedBefore ? 60000 : Math.min(300000, interval * 2)
    interruptedBefore = true
  }
  function recovered() {
    interval = 60000
    interruptedBefore = false
    awaitingSend = false
    publish('connected')
  }
  async function suspend(reason: typeof status) {
    fence()
    const automatic = reason !== 'paused'
    binding.pause = automatic ? 'access' : 'manual'
    if (automatic) {
      interrupted(reason)
    } else {
      awaitingSend = false
    }
    retryAt = 0
    publish(reason)
    const result = await deps.call({ kind: 'pause', generation: binding.generation, automatic })
    if (result.outcome === 'unknown') {
      uncertain()
    }
  }
  function uncertain() {
    fence()
    diagnostics.record('delivery-unknown')
    awaitingSend = false
    binding.deliveryUnknown = true
    binding.pause = 'manual'
    status = 'paused'
    deps.changed()
  }
  async function inspect(allow: boolean, checkDisk: boolean) {
    const { automation, accounts, ...info } = await deps.accounts(allow).catch((error) => {
      diagnostics.record('account-check')
      throw error
    })
    const readable = !checkDisk || (await deps.readable())
    const reason =
      !readable || automation === 'denied' || automation === 'ask'
        ? 'permission'
        : automation === 'closed'
          ? status === 'signed-out' ||
            status === 'account' ||
            (!awaitingSend && (status === 'permission' || status === 'not-ready'))
            ? status
            : 'connected'
          : accounts.some((a) => a.id === binding.accountId && a.address === binding.address)
            ? 'connected'
            : info.unverified
              ? 'not-ready'
              : accounts.length
                ? 'account'
                : 'signed-out'
    destinations = receivingAddresses(binding.address, info.aliases, destinations)
    return { reason, automation, readable } as const
  }
  async function refused(reason: 'permission' | IMessageProblem) {
    if (++failures >= 3) {
      awaitingSend = true
      await suspend(reason)
    } else {
      diagnostics.record(reason)
      retryAt = deps.now() + failures * 2000
    }
  }
  // Verify identity before admitting a fresh batch or handing a reply to Messages.
  const guarded: Transport = async (command) => {
    const before = revision
    const active = () => !stopped && before === revision && !!bridge
    const verify = async () => {
      const { reason } = await inspect(false, false)
      if (active() && reason !== 'connected') {
        await suspend(reason)
      }
      return active() && reason === 'connected'
    }
    if (!active() || (command.kind === 'reply' && (deps.now() < retryAt || !(await verify())))) {
      return {}
    }
    const check = command.kind === 'scan' || command.kind === 'reply'
    const result = await deps.call(check ? { ...command, destinations } : command)
    if (!active() || (result.rows?.length && !(await verify()))) {
      return {}
    }
    if (result.outcome === 'permission' || isProblem(result.outcome)) {
      await (command.kind === 'reply' ? refused(result.outcome) : suspend(result.outcome))
      return result
    }
    if (result.outcome === 'submitted') {
      failures = retryAt = 0
      if (awaitingSend) {
        recovered()
      }
    }
    if (result.outcome === 'unknown') {
      // The sender reserved this attempt before invoking Messages. Never resend blindly.
      uncertain()
    } else if (result.outcome === 'paused') {
      diagnostics.record('reader-paused')
      await suspend('paused')
    }
    return result
  }
  function refresh(allow = false, resume = false) {
    if (stopped || (!resume && binding.pause === 'manual' && status === 'paused')) {
      return
    }
    changing ??= update(allow).finally(() => {
      changing = undefined
    })
    return changing
  }
  async function update(allow: boolean) {
    const before = revision
    checked = deps.now()
    const access = await inspect(allow, true)
    if (stopped || before !== revision) {
      return
    }
    if (access.reason !== 'connected') {
      if (binding.pause) {
        interrupted(access.reason)
        publish(access.reason)
      } else {
        await suspend(access.reason)
      }
      return access
    }
    if (binding.pause) {
      const next = await deps.call({ kind: 'resume', generation: binding.generation, destinations })
      if (!next.binding) {
        const issue =
          isProblem(next.outcome) || next.outcome === 'permission' ? next.outcome : 'database'
        interrupted(issue)
        publish(issue)
        return access
      }
      binding = next.binding
      if (!awaitingSend) {
        failures = retryAt = 0
        actionToken = randomUUID()
      }
      if (stopped || before !== revision) {
        return
      }
    }
    bridge ??= createIMessageBridge(binding, { ...deps, call: guarded })
    // Access alone doesn't prove Messages can send to the verified chat.
    if (!awaitingSend) {
      recovered()
    }
    return access
  }
  return {
    state,
    drain: () => bridge?.drain() ?? Promise.resolve(),
    ready: () => (!bridge && !stopped && (!checked || changing) ? refresh() : undefined),
    bridge: () => bridge,
    async poll() {
      if (stopped || changing) {
        return
      }
      if (binding.pause === 'manual' && status === 'paused') {
        return
      }
      if (!checked || deps.now() - checked >= interval) {
        await refresh()
      }
      const current = bridge
      try {
        await current?.poll()
      } catch (error) {
        if (!current || current !== bridge) {
          return
        }
        if (!(error instanceof Error) || error.message !== 'paused') {
          diagnostics.record(
            error instanceof Error && error.message === 'busy' ? 'busy' : 'read-failed'
          )
          throw error
        }
        diagnostics.record('reader-paused')
        const before = revision
        const readable = await deps.readable()
        if (before === revision) {
          await suspend(readable ? 'paused' : 'permission')
        }
      }
    },
    async manage(action: IMessageManagement) {
      if (changing && binding.pause) {
        await changing
      }
      if (stopped || action.generation !== actionToken || action.botId !== binding.botId) {
        throw new Error('IMESSAGE_CONNECTION_CHANGED')
      }
      switch (action.operation) {
        case 'diagnostics':
          return diagnostics.snapshot(deps.call, binding.generation, () => ({
            card: state(''),
            retry: {
              failures,
              retryAt,
              checked,
              interval,
              automatic: binding.pause !== 'manual',
              awaitingSend
            }
          }))
        case 'open':
          await deps.openMessages(status === 'signed-out' ? undefined : binding.owner)
          return refresh(false, status === 'signed-out')
        case 'pause':
          return suspend('paused')
        case 'remove':
          try {
            await this.disconnect()
          } catch (error) {
            stopped = false
            checked = 0
            throw error
          }
          return
        case 'refresh':
        case 'resume':
        case 'allow':
          return refresh(action.operation === 'allow', action.operation === 'resume')
      }
    },
    stop() {
      stopped = true
      fence()
    },
    async disconnect() {
      this.stop()
      await changing?.catch(() => {})
      await deps.call({ kind: 'disconnect', generation: binding.generation })
    }
  }
}
