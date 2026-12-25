import { describe, expect, it } from 'vitest'
import { spawnProxyCommand } from './ssh-proxy-command'

async function proxyOutput(command: string, user: string): Promise<string> {
  const { process: child, sock } = spawnProxyCommand(
    { kind: 'proxy-command', command },
    'example.test',
    22,
    user
  )
  let output = ''
  sock.on('data', (data: Buffer) => {
    output += data.toString()
  })
  await new Promise<void>((resolve) => child.on('close', () => resolve()))
  return output
}

describe('spawnProxyCommand', () => {
  it('expands only the tokens a ProxyCommand uses, with values taken literally', async () => {
    // An unsafe user that the command never names must not refuse the connection.
    expect(await proxyOutput('echo host=%h port=%p', 'a&b')).toMatch(/host=.?example\.test/)
    // `$$` and `` $` `` are replacement patterns, not text, when a value is a replacement string.
    const output = await proxyOutput('echo user=%r end', 'a$$b$`c')
    expect(output).toContain('a$$b$`c')
    expect(output).not.toContain('echo user=')
  })
})
