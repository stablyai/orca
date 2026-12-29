import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { listVastInstances } from './vast-instance-list'

type FakeAnswer = { status: number; body: unknown }
type SeenRequest = { path: string; afterToken: string | null; authorization: string | undefined }

/** An offline stand-in for Vast.ai's instance list; no test here reaches the real service. */
class FakeVastServer {
  readonly seen: SeenRequest[] = []
  private readonly server: Server
  private readonly answers: FakeAnswer[]

  constructor(answers: FakeAnswer[]) {
    this.answers = [...answers]
    this.server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://fake')
      this.seen.push({
        path: url.pathname,
        afterToken: url.searchParams.get('after_token'),
        authorization: request.headers.authorization
      })
      const answer = this.answers.shift() ?? { status: 500, body: 'no answer queued' }
      response.writeHead(answer.status, { 'content-type': 'application/json' })
      response.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body))
    })
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    const address = this.server.address()
    if (address === null || typeof address === 'string') {
      throw new Error('fake Vast.ai server has no port')
    }
    return `http://127.0.0.1:${address.port}`
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()))
  }
}

let fake: FakeVastServer | null = null

async function startFake(
  answers: FakeAnswer[]
): Promise<{ server: FakeVastServer; baseUrl: string }> {
  fake = new FakeVastServer(answers)
  return { server: fake, baseUrl: await fake.start() }
}

afterEach(async () => {
  await fake?.stop()
  fake = null
})

const noWait = (): Promise<void> => Promise.resolve()

describe('listVastInstances', () => {
  it('pages through the list and picks the SSH address the Vast CLI would dial', async () => {
    const { server, baseUrl } = await startFake([
      {
        status: 200,
        body: {
          next_token: 'page-2',
          instances: [
            {
              id: 101,
              label: 'trainer',
              actual_status: 'running',
              gpu_name: 'RTX 4090',
              num_gpus: 2,
              dph_total: 0.8125,
              ssh_host: 'ssh4.vast.ai',
              ssh_port: 31000,
              public_ipaddr: ' 203.0.113.7 ',
              image_runtype: 'ssh_direc ssh_proxy',
              ports: { '22/tcp': [{ HostIp: '0.0.0.0', HostPort: '40022' }] }
            },
            {
              id: 102,
              label: '',
              actual_status: 'running',
              ssh_host: 'ssh7.vast.ai',
              ssh_port: 31234,
              image_runtype: 'jupyter_proxy ssh_proxy'
            }
          ]
        }
      },
      {
        status: 200,
        body: {
          next_token: null,
          instances: [
            { id: 103, actual_status: 'running', ssh_host: 'ssh2.vast.ai', ssh_port: 12000 },
            { id: 104, actual_status: 'stopped', ssh_host: 'ssh2.vast.ai', ssh_port: 12002 },
            // A hostile answer must not become an ssh option.
            { id: 105, actual_status: 'running', ssh_host: '-oProxyCommand=sh', ssh_port: 22 },
            { label: 'row without an id' }
          ]
        }
      }
    ])

    const result = await listVastInstances('test-key', { baseUrl, wait: noWait })

    expect(result).toEqual({
      ok: true,
      truncated: false,
      instances: [
        {
          id: 101,
          label: 'trainer',
          status: 'running',
          gpuName: 'RTX 4090',
          gpuCount: 2,
          dollarsPerHour: 0.8125,
          ssh: { host: '203.0.113.7', port: 40022, route: 'direct' }
        },
        {
          id: 102,
          label: null,
          status: 'running',
          gpuName: null,
          gpuCount: null,
          dollarsPerHour: null,
          ssh: { host: 'ssh7.vast.ai', port: 31235, route: 'proxy' }
        },
        {
          id: 103,
          label: null,
          status: 'running',
          gpuName: null,
          gpuCount: null,
          dollarsPerHour: null,
          ssh: { host: 'ssh2.vast.ai', port: 12000, route: 'proxy' }
        },
        {
          id: 104,
          label: null,
          status: 'stopped',
          gpuName: null,
          gpuCount: null,
          dollarsPerHour: null,
          ssh: null
        },
        {
          id: 105,
          label: null,
          status: 'running',
          gpuName: null,
          gpuCount: null,
          dollarsPerHour: null,
          ssh: null
        }
      ]
    })
    expect(server.seen).toEqual([
      { path: '/api/v1/instances/', afterToken: null, authorization: 'Bearer test-key' },
      { path: '/api/v1/instances/', afterToken: 'page-2', authorization: 'Bearer test-key' }
    ])
  })

  it('reports a refused key without echoing it', async () => {
    const { baseUrl } = await startFake([
      { status: 401, body: { success: false, error: 'auth_error', msg: 'bad key test-key' } }
    ])

    const result = await listVastInstances('test-key', { baseUrl, wait: noWait })

    expect(result).toEqual({ ok: false, reason: 'key-rejected' })
  })

  it('asks again after a rate limit, then gives up', async () => {
    const limited = { status: 429, body: 'API requests too frequent: endpoint threshold=2.0' }
    const { baseUrl } = await startFake([
      limited,
      { status: 200, body: { instances: [{ id: 7, actual_status: 'loading' }] } }
    ])
    const recovered = await listVastInstances('test-key', { baseUrl, wait: noWait })
    expect(recovered).toMatchObject({ ok: true, instances: [{ id: 7, status: 'loading' }] })
    await fake?.stop()

    const second = await startFake([limited, limited, limited, limited])
    const refused = await listVastInstances('test-key', { baseUrl: second.baseUrl, wait: noWait })
    expect(refused).toEqual({ ok: false, reason: 'rate-limited' })
    expect(second.server.seen).toHaveLength(4)
  })
})
