import { describe, expect, it } from 'vitest'
import { jumpHostSpawnArgs, spawnProxyCommand } from './ssh-proxy-command'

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

  it('brackets bare IPv6 target hosts in ProxyJump -W arguments without double-bracketing', () => {
    expect(jumpHostSpawnArgs('bastion', '2001:db8::1', 22)).toEqual([
      '-W',
      '[2001:db8::1]:22',
      '--',
      'bastion'
    ])
    expect(jumpHostSpawnArgs('hop1,bastion', '[::1]', 2222)).toEqual([
      '-W',
      '[::1]:2222',
      '-J',
      'hop1',
      '--',
      'bastion'
    ])
  })
})
