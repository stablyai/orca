import { homedir } from 'node:os'
import {
  connectMessagesClient,
  createOutbox,
  HubConfigError,
  loadHubConfig,
  McpToolError,
  OutboxError,
  resolveHubPath
} from './quibo-core.mjs'
import { sendBlocked } from './sample-mode.mjs'
import { ackSample } from './unread.mjs'

export const MESSAGE_MAX_LENGTH = 8000

export class SendRefused extends Error {}

export function required(value, name) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new SendRefused(`${name} is required`)
  }
  return value
}

function messageText(value) {
  if (required(value, 'Message').length > MESSAGE_MAX_LENGTH) {
    throw new SendRefused(`Message is longer than ${MESSAGE_MAX_LENGTH} characters`)
  }
  return value
}

/** @param {import('orca/worker').OrcaWorker} orca */
async function requireSending(orca) {
  // Before any hub config is read, so sample mode cannot reach an MCP server.
  if (await sendBlocked(orca)) {
    throw new SendRefused('Sample data: nothing is sent. Turn it off and refresh the Inbox.')
  }
}

/** @param {import('orca/worker').OrcaWorker} orca */
async function targetHub(orca, session) {
  await requireSending(orca)
  // Send where the Inbox reads: the selected project, else the configured folder only.
  const project = await session()
  const folder = project
    ? project.config.root
    : String((await orca.settings.get('hubFolder')) ?? '').trim()
  if (!folder) {
    throw new SendRefused('Set the MCP hub folder setting to send messages')
  }
  const root = resolveHubPath(homedir(), folder)
  return { root, config: mcpConfig(root) }
}

function mcpConfig(root) {
  let config
  try {
    config = loadHubConfig(root)
  } catch (error) {
    if (error instanceof HubConfigError) {
      throw error
    }
    throw new SendRefused('Cannot read workspace.json in the MCP hub folder')
  }
  if (!config.mcp) {
    throw new SendRefused('workspace.json has no mcp entry')
  }
  return config
}

/** @param {import('orca/worker').OrcaWorker} orca */
export async function withMessages(orca, session, deliver) {
  const { root, config } = await targetHub(orca, session)
  const client = await connectMessagesClient(config.mcp, { cwd: root })
  try {
    await deliver(client)
  } finally {
    await client.close().catch(() => {})
  }
}

export function failure(error) {
  const shown = [SendRefused, McpToolError, HubConfigError, OutboxError].some(
    (type) => error instanceof type
  )
  // Other errors may quote the server command or URL, which can hold secrets.
  return shown ? error.message : 'The MCP server did not answer. Check the mcp entry.'
}

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {() => Promise<{ config: { root: string } } | null>} session The selected project.
 */
export function registerCompose(orca, session) {
  const outbox = createOutbox({
    store: {
      load: async () => orca.storage.get('outbox'),
      save: async (entries) => orca.storage.set('outbox', entries)
    },
    connect: async (root) => {
      await requireSending(orca)
      return connectMessagesClient(mcpConfig(root).mcp, { cwd: root })
    }
  })

  /** Queues while the server is unreachable; only a rejection is an error. */
  async function submit(message) {
    const { root } = await targetHub(orca, session)
    const result = await outbox.submit(root, message)
    if (result.status === 'failed') {
      return { error: result.error }
    }
    return result.status === 'sent'
      ? { error: null, messageId: result.messageId }
      : { error: null, messageId: null, held: result.status }
  }

  orca.panels.handle('outbox', async () => {
    const { reconnecting, entries } = await outbox.status()
    return {
      reconnecting,
      entries: entries.map(({ id, state, error, message }) => ({
        id,
        state,
        error: error ?? null,
        to: message.kind === 'send' ? message.to : `reply to #${message.replyTo}`,
        text: message.text
      }))
    }
  })

  orca.panels.handle('outbox-resolve', async (input) => {
    try {
      const action = input?.action === 'retry' ? 'retry' : 'discard'
      await outbox.resolve(String(input?.id ?? ''), action)
      return { error: null }
    } catch (error) {
      return { error: failure(error) }
    }
  })

  orca.panels.handle('send', async (input) => {
    try {
      const to = required(input?.to, 'Recipient').trim()
      const text = messageText(input?.text)
      const ticket = typeof input?.ticket === 'string' ? input.ticket.trim() : ''
      return await submit({ kind: 'send', to, text, ...(ticket ? { ticket } : {}) })
    } catch (error) {
      return { error: failure(error) }
    }
  })

  orca.panels.handle('ack', async (input) => {
    try {
      const id = String(required(String(input?.id ?? ''), 'Message id'))
      if (Number(id) < 0) {
        ackSample(Number(id))
      } else {
        await withMessages(orca, session, (client) => client.ack(id))
      }
      return { error: null }
    } catch (error) {
      return { error: failure(error) }
    }
  })

  orca.panels.handle('reply', async (input) => {
    try {
      const id = String(required(String(input?.id ?? ''), 'Message id'))
      const text = messageText(input?.text)
      if (Number(id) < 0) {
        throw new SendRefused('This is a sample message. Refresh the Inbox.')
      }
      return await submit({ kind: 'reply', replyTo: id, text })
    } catch (error) {
      return { error: failure(error) }
    }
  })

  return { flush: outbox.flush, submit }
}
