import { randomUUID } from 'node:crypto'
import { runProcess } from '@orca/process-host'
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

export async function openMessages(recipient?: string) {
  const result = await runProcess({
    program: '/usr/bin/open',
    args: [
      '-b',
      'com.apple.MobileSMS',
      ...(recipient ? [`sms:${encodeURIComponent(recipient)}`] : [])
    ],
    timeoutMs: 5000,
    maxOutputBytes: 4096
  })
  if (result.code !== 0 || result.timedOut) {
    throw new Error('IMESSAGE_OPEN_FAILED')
  }
}

function isProblem(value: unknown): value is IMessageProblem {
  return value === 'account' || value === 'database' || value === 'chat' || value === 'not-ready'
}

export function createIMessageSession(initial: Binding, deps: Deps) {
  let binding = initial
  // Action tokens rotate on resume. Journal and conversation IDs live until removal.
  let actionToken = randomUUID()
  let status: IMessageCard['status'] | IMessageProblem = binding.pause ? 'paused' : 'connected'
  let bridge: ReturnType<typeof createIMessageBridge> | undefined
  let stopped = false
  let changing: ReturnType<typeof update> | undefined
  let checked = 0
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
  async function suspend(reason: typeof status) {
    fence()
    const automatic = reason !== 'paused'
    binding.pause = automatic ? 'access' : 'manual'
    publish(reason)
    checked = deps.now()
    await deps.call({ kind: 'pause', generation: binding.generation, automatic })
  }
  async function inspect(allow: boolean, checkDisk: boolean) {
    const { automation, accounts, unverified } = await deps.accounts(allow)
    const readable = !checkDisk || (await deps.readable())
    const reason =
      !readable || automation === 'denied' || automation === 'ask'
        ? 'permission'
        : automation === 'closed'
          ? status === 'signed-out' || status === 'account'
            ? status
            : 'connected'
          : accounts.some((a) => a.id === binding.accountId && a.address === binding.address)
            ? 'connected'
            : unverified
              ? 'not-ready'
              : accounts.length
                ? 'account'
                : 'signed-out'
    return { reason, automation, readable } as const
  }
  async function refused(reason: 'permission' | IMessageProblem) {
    if (++failures >= 3) {
      await suspend(reason)
    } else {
      retryAt = deps.now() + failures * 2000
    }
  }
  // Verify identity before admitting a fresh batch or handing a reply to Messages.
  const guarded: Transport = async (command) => {
    const before = revision
    const active = () => !stopped && before === revision && !!bridge
    const verify = async () => {
      const { reason } = await inspect(false, false)
      if (!active()) {
        return false
      }
      if (reason !== 'connected') {
        await suspend(reason)
        return false
      }
      return true
    }
    if (!active() || (command.kind === 'reply' && (deps.now() < retryAt || !(await verify())))) {
      return {}
    }
    const result = await deps.call(command)
    if (!active() || (result.rows?.length && !(await verify()))) {
      return {}
    }
    if (result.outcome === 'permission' || isProblem(result.outcome)) {
      await (command.kind === 'reply' ? refused(result.outcome) : suspend(result.outcome))
      return result
    }
    if (result.outcome === 'submitted') {
      failures = 0
    }
    if (result.outcome === 'unknown') {
      // The sender reserved this attempt before invoking Messages. Never resend blindly.
      fence()
      binding.deliveryUnknown = true
      binding.pause = 'manual'
      publish('paused')
    } else if (result.outcome === 'paused') {
      await suspend('paused')
    }
    return result
  }
  function refresh(allow = false, resume = false) {
    if (stopped || (!resume && binding.pause === 'manual')) {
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
      if (binding.pause === 'access') {
        publish(access.reason)
      } else {
        await suspend(access.reason)
      }
      return access
    }
    if (binding.pause) {
      const next = await deps.call({ kind: 'resume', generation: binding.generation })
      if (!next.binding) {
        publish(
          isProblem(next.outcome) || next.outcome === 'permission' ? next.outcome : 'database'
        )
        return access
      }
      binding = next.binding
      failures = retryAt = 0
      actionToken = randomUUID()
      if (stopped || before !== revision) {
        return
      }
    }
    bridge ??= createIMessageBridge(binding, { ...deps, call: guarded })
    publish('connected')
    return access
  }
  return {
    state,
    async poll() {
      if (stopped || changing) {
        return
      }
      if (binding.pause === 'manual') {
        return
      }
      if (!checked || deps.now() - checked >= 60000) {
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
          throw error
        }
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
        case 'open':
          await deps.openMessages(status === 'signed-out' ? undefined : binding.owner)
          return refresh()
        case 'pause':
          return suspend('paused')
        case 'remove':
          return this.disconnect()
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
