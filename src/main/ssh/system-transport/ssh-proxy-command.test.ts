import { describe, expect, it } from 'vitest'
import { expandProxyCommandTokens, spawnProxyCommand } from './ssh-proxy-command'

async function proxyOutput(command: string, user: string, alias = 'my-alias'): Promise<string> {
  const { process: child, sock } = spawnProxyCommand(
    { kind: 'proxy-command', command },
    'example.test',
    22,
    user,
    alias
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

  it('gives the proxy the alias for %n and a literal percent for %%', async () => {
    const output = await proxyOutput('echo alias=%n literal=%%h end', 'bob')
    expect(output).toMatch(/alias=.?my-alias.? literal=%h end/)
  })
})

describe('expandProxyCommandTokens', () => {
  const values = { h: 'example.test', n: 'my-alias', p: '22', r: 'bob' }

  it.each([
    // Controls: the tokens that already worked, and sequences that are not tokens.
    ['ssh -W %h:%p -l %r gw', "ssh -W 'example.test':'22' -l 'bob' gw"],
    ['echo %x %H %', 'echo %x %H %'],
    ['echo plain', 'echo plain'],
    // %n is the alias, and %% is one literal percent, read left to right.
    ['proxy %n', "proxy 'my-alias'"],
    ['proxy %%', 'proxy %'],
    ['proxy %%h', 'proxy %h'],
    ['proxy %%n', 'proxy %n'],
    ['proxy %%%h', "proxy %'example.test'"],
    ['proxy %%%%h', 'proxy %%h'],
    ['proxy %n %h %%h %r %p', "proxy 'my-alias' 'example.test' %h 'bob' '22'"]
  ])('expands %s for a POSIX shell', (command, expected) => {
    expect(expandProxyCommandTokens(command, values, 'linux')).toBe(expected)
  })

  it('does not scan an inserted value for more tokens', () => {
    expect(expandProxyCommandTokens('proxy %n', { ...values, n: '%h%%' }, 'linux')).toBe(
      "proxy '%h%%'"
    )
  })

  it.each([
    ['proxy %n %h', 'proxy "my-alias" "example.test"'],
    // cmd reads %name% first, so a literal percent needs a caret outside quotes ...
    ['proxy %%h', 'proxy ^%h'],
    ['proxy %%PATH%%', 'proxy ^%PATH^%'],
    // ... and a caret is literal inside quotes, so the quote is closed around it.
    ['proxy "a %%PATH%% b"', 'proxy "a "^%"PATH"^%" b"'],
    ['proxy "x" %% "y"', 'proxy "x" ^% "y"']
  ])('expands %s for cmd', (command, expected) => {
    expect(expandProxyCommandTokens(command, values, 'win32')).toBe(expected)
  })

  it('refuses an alias cmd cannot quote only when the command uses %n', () => {
    const unsafe = { ...values, n: 'a&b' }
    expect(expandProxyCommandTokens('proxy %h', unsafe, 'win32')).toBe('proxy "example.test"')
    expect(() => expandProxyCommandTokens('proxy %n', unsafe, 'win32')).toThrow(
      /cannot be safely expanded/
    )
  })
})
