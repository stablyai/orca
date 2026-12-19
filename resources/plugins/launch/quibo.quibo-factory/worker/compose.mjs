import { homedir } from 'node:os'
import {
  connectMessagesClient,
  HubConfigError,
  loadHubConfig,
  McpToolError,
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
export async function withMessages(orca, session, deliver) {
  // Before any hub config is read, so sample mode cannot reach an MCP server.
  if (await sendBlocked(orca)) {
    throw new SendRefused('Sample data: nothing is sent. Turn it off and refresh the Inbox.')
  }
  // Send where the Inbox reads: the selected project, else the configured folder only.
  const project = await session()
  const folder = project
    ? project.config.root
    : String((await orca.settings.get('hubFolder')) ?? '').trim()
  if (!folder) {
    throw new SendRefused('Set the MCP hub folder setting to send messages')
  }
  const root = resolveHubPath(homedir(), folder)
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
  const client = await connectMessagesClient(config.mcp, { cwd: root })
  try {
    await deliver(client)
  } finally {
    await client.close().catch(() => {})
  }
}

export function failure(error) {
  const shown =
    error instanceof SendRefused || error instanceof McpToolError || error instanceof HubConfigError
  // Other errors may quote the server command or URL, which can hold secrets.
  return shown ? error.message : 'The MCP server did not answer. Check the mcp entry.'
}

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {() => Promise<{ config: { root: string } } | null>} session The selected project.
 */
export function registerCompose(orca, session) {
  orca.panels.handle('send', async (input) => {
    try {
      const to = required(input?.to, 'Recipient').trim()
      const text = messageText(input?.text)
      const ticket = typeof input?.ticket === 'string' ? input.ticket.trim() : ''
      await withMessages(orca, session, (client) =>
        client.sendMessage({ to, text, ...(ticket ? { ticket } : {}) })
      )
      return { error: null }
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
      await withMessages(orca, session, (client) => client.reply(id, text))
      return { error: null }
    } catch (error) {
      return { error: failure(error) }
    }
  })
}
