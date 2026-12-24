import { createServer } from 'node:http'
import { afterEach, expect, it } from 'vitest'
import { getMainHttpClient, setMainHttpClient } from './http-client'
import { type Cleanups, listen } from './node-env-proxy-fetch.test-fixture'

const cleanups: Cleanups = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

it('sends headless requests past an unsupported SOCKS proxy only to explicitly bypassed hosts', async () => {
  setMainHttpClient(null)
  const received: string[] = []
  const outsidePort = await listen(
    createServer((_req, res) => {
      received.push('outside')
      res.end('outside')
    }),
    cleanups
  )
  const bypassedPort = await listen(
    createServer((req, res) => {
      received.push(req.url ?? '')
      if (req.url === '/redirect') {
        res.writeHead(302, { location: `http://127.0.0.1:${outsidePort}/` }).end()
      } else {
        res.end('direct')
      }
    }),
    cleanups
  )
  const request = (port: number, path: string, rules: string, beforeSend?: () => void) =>
    getMainHttpClient().fetchThroughProxy!(
      { httpProxyUrl: 'socks5://127.0.0.1:1', httpProxyBypassRules: rules },
      `http://127.0.0.1:${port}${path}`,
      { beforeSend }
    )
  const bypassed = `<-loopback>;127.0.0.1:${bypassedPort}`

  await expect(request(outsidePort, '/', bypassed)).rejects.toThrow('Unsupported proxy protocol')
  await expect(request(bypassedPort, '/', '')).rejects.toThrow('Unsupported proxy protocol')
  const fence = () => {
    throw new Error('fenced')
  }
  await expect(request(bypassedPort, '/', bypassed, fence)).rejects.toThrow('fenced')
  expect(received).toEqual([])

  expect(await (await request(bypassedPort, '/ok', bypassed)).text()).toBe('direct')
  await expect(request(bypassedPort, '/redirect', bypassed)).rejects.toThrow()
  expect(received).toEqual(['/ok', '/redirect'])
})
