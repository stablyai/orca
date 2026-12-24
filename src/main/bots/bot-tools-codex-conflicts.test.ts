import { describe, expect, it, vi } from 'vitest'
import { CodexAppServerRequestError } from '../codex/app-server/codex-app-server-request-error'
import {
  codexRefusedThreadServer,
  openWithoutRefusedCodexServers,
  withoutCodexMcpConflicts
} from './bot-tools-codex-conflicts'

/** What Codex 0.171 answers a thread whose server has both a command and a URL. */
const refusal = (method: string, name: string) => {
  const text = `failed to load configuration: url is not supported for stdio\nin \`mcp_servers.${name}\``
  return new CodexAppServerRequestError(
    method,
    -32600,
    `codex app-server ${method} failed: ${text}`,
    text
  )
}

describe('withoutCodexMcpConflicts', () => {
  it('drops every key of a server whose kind differs from the one the read shows', () => {
    const read = {
      config: { mcp_servers: { notion: { command: 'npx', args: [] }, docs: { url: 'https://o' } } }
    }
    expect(
      withoutCodexMcpConflicts(read, {
        'mcp_servers.notion.url': 'https://n/mcp',
        'mcp_servers.notion.http_headers': { authorization: 'Bearer t' },
        'mcp_servers.notionx.url': 'https://x/mcp',
        'mcp_servers.docs.command': 'node',
        'mcp_servers.docs.args': ['server.js'],
        web_search: 'disabled'
      })
    ).toEqual({
      threadConfig: { 'mcp_servers.notionx.url': 'https://x/mcp', web_search: 'disabled' },
      leftOut: ['notion', 'docs']
    })
  })

  it('keeps the config when the read shows no conflict or can’t be read', () => {
    const config = { 'mcp_servers.notion.url': 'https://n/mcp' }
    for (const read of [
      undefined,
      {},
      { config: { mcp_servers: 'odd' } },
      { config: { mcp_servers: { notion: {} } } },
      { config: { mcp_servers: { notion: { url: 'https://o/mcp' } } } }
    ]) {
      expect(withoutCodexMcpConflicts(read, config)).toEqual({ threadConfig: config, leftOut: [] })
    }
  })
})

describe('codexRefusedThreadServer', () => {
  const config = { 'mcp_servers.notion.url': 'https://n/mcp', web_search: 'live' }

  it('names a server this config adds that Codex refused to open with', () => {
    expect(codexRefusedThreadServer(refusal('thread/start', 'notion'), config)).toBe('notion')
    expect(codexRefusedThreadServer(refusal('thread/resume', 'notion'), config)).toBe('notion')
  })

  it('names nothing for another error, call, or a server the config doesn’t add', () => {
    expect(codexRefusedThreadServer(refusal('thread/start', 'linear'), config)).toBeNull()
    expect(codexRefusedThreadServer(refusal('turn/start', 'notion'), config)).toBeNull()
    expect(codexRefusedThreadServer(new Error('url is not supported for stdio'), config)).toBeNull()
    const other = new CodexAppServerRequestError('thread/start', -32600, 'bad', 'bad')
    expect(codexRefusedThreadServer(other, config)).toBeNull()
  })
})

describe('openWithoutRefusedCodexServers', () => {
  it('retries a refused fork once, preserving disabled servers and unrelated settings', async () => {
    const attempts: (Record<string, unknown> | undefined)[] = []
    const config = {
      'mcp_servers.notion.url': 'http://localhost/mcp',
      'mcp_servers.notion.enabled': false,
      'mcp_servers.docs.command': 'node',
      web_search: 'disabled'
    }
    const result = await openWithoutRefusedCodexServers(config, async (sent) => {
      attempts.push(sent)
      if (sent?.['mcp_servers.notion.url']) {
        throw refusal('thread/fork', 'notion')
      }
      return 'child'
    })
    expect(result).toEqual({ opened: 'child', leftOut: ['notion'] })
    expect(attempts).toEqual([
      config,
      {
        'mcp_servers.notion.enabled': false,
        'mcp_servers.docs.command': 'node',
        web_search: 'disabled'
      }
    ])
  })

  it('opens again without each server Codex refuses, once per server', async () => {
    const config = {
      'mcp_servers.notion.url': 'https://n/mcp',
      'mcp_servers.notion.http_headers': { a: 'b' },
      'mcp_servers.notionx.url': 'https://x/mcp',
      'mcp_servers.docs.command': 'npx',
      'mcp_servers.linear.url': 'https://l/mcp'
    }
    const open = vi.fn(async (sent: Record<string, unknown> | undefined) => {
      if (sent?.['mcp_servers.notion.url']) {
        throw refusal('thread/start', 'notion')
      }
      if (sent?.['mcp_servers.docs.command']) {
        throw refusal('thread/start', 'docs')
      }
      return 'opened'
    })
    expect(await openWithoutRefusedCodexServers(config, open)).toEqual({
      opened: 'opened',
      leftOut: ['notion', 'docs']
    })
    expect(open).toHaveBeenCalledTimes(3)
    expect(open).toHaveBeenLastCalledWith({
      'mcp_servers.notionx.url': 'https://x/mcp',
      'mcp_servers.linear.url': 'https://l/mcp'
    })
  })

  it('after the first refusal, reads once and leaves out every clash the read shows', async () => {
    const config = {
      'mcp_servers.notion.url': 'https://n/mcp',
      'mcp_servers.docs.command': 'npx',
      'mcp_servers.jira.url': 'https://j/mcp',
      'mcp_servers.linear.url': 'https://l/mcp'
    }
    const loaded = { notion: { command: 'n' }, docs: { url: 'https://d' }, jira: { command: 'j' } }
    const readConfig = vi.fn(async () => ({ config: { mcp_servers: loaded } }))
    const open = vi.fn(async (sent: Record<string, unknown> | undefined) => {
      for (const name of ['notion', 'docs', 'jira']) {
        if (Object.keys(sent ?? {}).some((key) => key.startsWith(`mcp_servers.${name}.`))) {
          throw refusal('thread/resume', name)
        }
      }
      return 'opened'
    })
    expect(await openWithoutRefusedCodexServers(config, open, { readConfig })).toEqual({
      opened: 'opened',
      leftOut: ['notion', 'docs', 'jira']
    })
    expect(open).toHaveBeenCalledTimes(2)
    expect(readConfig).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenLastCalledWith({ 'mcp_servers.linear.url': 'https://l/mcp' })
  })

  it('reads nothing when the open succeeds, and refuses one at a time when the read fails', async () => {
    const readConfig = vi.fn(async () => ({}))
    const ok = vi.fn(async () => 'opened')
    await openWithoutRefusedCodexServers({ 'mcp_servers.notion.url': 'u' }, ok, { readConfig })
    expect(readConfig).not.toHaveBeenCalled()

    const failing = vi.fn(async () => {
      throw new Error('config/read timed out')
    })
    const open = vi.fn(async (sent: Record<string, unknown> | undefined) => {
      if (sent?.['mcp_servers.notion.url']) {
        throw refusal('thread/start', 'notion')
      }
      if (sent?.['mcp_servers.docs.command']) {
        throw refusal('thread/start', 'docs')
      }
      return 'opened'
    })
    const config = { 'mcp_servers.notion.url': 'u', 'mcp_servers.docs.command': 'npx' }
    expect(await openWithoutRefusedCodexServers(config, open, { readConfig: failing })).toEqual({
      opened: 'opened',
      leftOut: ['notion', 'docs']
    })
    expect(failing).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(3)
  })

  it('keeps a key turning the refused name off', async () => {
    const config = {
      'mcp_servers.notion.url': 'https://n/mcp',
      'mcp_servers.notion.enabled': false
    }
    const open = vi.fn(async (sent: Record<string, unknown> | undefined) => {
      if (sent?.['mcp_servers.notion.url']) {
        throw refusal('thread/start', 'notion')
      }
      return 'opened'
    })
    await openWithoutRefusedCodexServers(config, open)
    expect(open).toHaveBeenLastCalledWith({ 'mcp_servers.notion.enabled': false })
  })

  it('passes any other failure on without opening again', async () => {
    const failure = new Error('spawn failed')
    const open = vi.fn(async () => {
      throw failure
    })
    await expect(
      openWithoutRefusedCodexServers({ 'mcp_servers.notion.url': 'u' }, open)
    ).rejects.toBe(failure)
    const unrelated = refusal('thread/start', 'linear')
    const again = vi.fn(async () => {
      throw unrelated
    })
    await expect(
      openWithoutRefusedCodexServers({ 'mcp_servers.notion.url': 'u' }, again)
    ).rejects.toBe(unrelated)
    expect(open).toHaveBeenCalledTimes(1)
    expect(again).toHaveBeenCalledTimes(1)
  })
})

describe('openWithoutRefusedCodexServers deadlines', () => {
  it('opens again for no timeout', async () => {
    const timeout = new CodexAppServerRequestError(
      'thread/start',
      -32001,
      'codex app-server thread/start timed out after 1000ms'
    )
    const open = vi.fn(async () => {
      throw timeout
    })
    await expect(
      openWithoutRefusedCodexServers({ 'mcp_servers.notion.url': 'n' }, open)
    ).rejects.toBe(timeout)
    expect(open).toHaveBeenCalledTimes(1)
  })
})
