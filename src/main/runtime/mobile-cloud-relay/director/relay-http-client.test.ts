import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { RelayAssignAbortedError, RelayAssignRateGate } from './relay-assign-rate-gate'
import { RelayHttpError, requestRelayAssignment } from './relay-http-client'

const DIRECTOR_URL = 'https://director.example.test'
const CELL_URL = 'https://cell-a.example.test'

function assignmentAnswer(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { v: 1, cellUrl: CELL_URL, assignmentEpoch: 3, lease: 'lease-token', ...extra }
}

function fakeDirector(answer: Record<string, unknown>) {
  const requests: { url: string; headers: Headers }[] = []
  const fetch: typeof globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), headers: new Headers(init?.headers) })
    return new Response(JSON.stringify(answer), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  }
  return { fetch, requests }
}

function assign(fetch: typeof globalThis.fetch) {
  return requestRelayAssignment({
    directorUrl: DIRECTOR_URL,
    relayToken: 'relay-token',
    relayHostId: 'host-under-test',
    fetch,
    assignRateGate: new RelayAssignRateGate()
  })
}

describe('requestRelayAssignment origin alternates', () => {
  it('advertises origin-alternates-v1 on POST /v1/assign', async () => {
    const director = fakeDirector(assignmentAnswer())
    await assign(director.fetch)
    expect(director.requests).toHaveLength(1)
    expect(director.requests[0].url).toBe(`${DIRECTOR_URL}/v1/assign`)
    expect(director.requests[0].headers.get('x-orca-host-capabilities')).toBe(
      'origin-alternates-v1, front-door-auth-v1'
    )
  })

  it('accepts a legacy assignment without optional routing fields', async () => {
    const assignment = await assign(fakeDirector(assignmentAnswer()).fetch)
    expect(assignment).toStrictEqual({
      v: 1,
      cellUrl: 'https://cell-a.example.test',
      assignmentEpoch: 3,
      lease: 'lease-token'
    })
  })

  it('carries valid alternates through in order', async () => {
    const alternates = ['https://edge.example.test', 'https://front-door.example.test']
    const assignment = await assign(
      fakeDirector(assignmentAnswer({ alternateCellUrls: alternates })).fetch
    )
    expect(assignment).toEqual(assignmentAnswer({ alternateCellUrls: alternates }))
  })

  it('drops entries equal to cellUrl, duplicated, or not canonical https origins', async () => {
    const cases: [unknown, string[] | undefined][] = [
      [[CELL_URL, 'https://edge.example.test'], ['https://edge.example.test']],
      [['https://edge.example.test', 'https://edge.example.test'], ['https://edge.example.test']],
      [['http://edge.example.test', 'https://edge.example.test/path'], undefined],
      [['https://edge.example.test/', 42], undefined],
      [[CELL_URL], undefined],
      [[], undefined],
      ['https://edge.example.test', undefined],
      [{ url: 'https://edge.example.test' }, undefined],
      [null, undefined]
    ]
    for (const [alternateCellUrls, expected] of cases) {
      const assignment = await assign(fakeDirector(assignmentAnswer({ alternateCellUrls })).fetch)
      expect(assignment.cellUrl).toBe(CELL_URL)
      expect(assignment.alternateCellUrls).toEqual(expected)
    }
  })

  it('reads at most two alternates', async () => {
    const assignment = await assign(
      fakeDirector(
        assignmentAnswer({
          alternateCellUrls: [
            'https://one.example.test',
            'https://two.example.test',
            'https://three.example.test'
          ]
        })
      ).fetch
    )
    expect(assignment.alternateCellUrls).toEqual([
      'https://one.example.test',
      'https://two.example.test'
    ])
  })

  it('still rejects unknown keys and an invalid cellUrl', async () => {
    await expect(assign(fakeDirector(assignmentAnswer({ surprise: true })).fetch)).rejects.toThrow(
      RelayHttpError
    )
    await expect(
      assign(
        fakeDirector(
          assignmentAnswer({
            cellUrl: 'https://cell-a.example.test/path',
            alternateCellUrls: ['https://edge.example.test']
          })
        ).fetch
      )
    ).rejects.toThrow(RelayHttpError)
  })
})

describe('requestRelayAssignment authOrigin', () => {
  const DOOR = 'https://front-door.director.example.test'

  it('keeps an authOrigin under the director host that is cellUrl or one of the alternates', async () => {
    const onDoor = await assign(
      fakeDirector({ ...assignmentAnswer({ authOrigin: DOOR }), cellUrl: DOOR }).fetch
    )
    expect(onDoor).toMatchObject({ cellUrl: DOOR, authOrigin: DOOR })
    const viaAlternate = await assign(
      fakeDirector(assignmentAnswer({ alternateCellUrls: [DOOR], authOrigin: DOOR })).fetch
    )
    expect(viaAlternate).toMatchObject({ cellUrl: CELL_URL, authOrigin: DOOR })
  })

  it('ignores an invalid authOrigin or one this assignment does not connect to', async () => {
    for (const authOrigin of [
      'https://other.director.example.test',
      'http://front-door.director.example.test',
      `${CELL_URL}/`,
      `${CELL_URL}/v1`,
      42,
      null,
      [CELL_URL]
    ]) {
      const assignment = await assign(fakeDirector(assignmentAnswer({ authOrigin })).fetch)
      expect(assignment.cellUrl).toBe(CELL_URL)
      expect('authOrigin' in assignment).toBe(false)
    }
  })

  it('ignores an authOrigin outside the director host even when the assignment connects to it', async () => {
    for (const origin of [
      'https://attacker.example.test',
      'https://evildirector.example.test',
      DIRECTOR_URL,
      'https://front-door.director.example.test:8443',
      'https://front-door.director.example.test.',
      'https://203.0.113.7',
      'https://10.0.0.5',
      'https://169.254.169.254',
      'https://127.0.0.1',
      'https://[::1]',
      'https://localhost'
    ]) {
      const assignment = await assign(
        fakeDirector({ ...assignmentAnswer({ authOrigin: origin }), cellUrl: origin }).fetch
      )
      expect(assignment.cellUrl).toBe(origin)
      expect('authOrigin' in assignment).toBe(false)
    }
  })

  it('ignores every authOrigin when the director itself is not a DNS name', async () => {
    const origin = 'https://door.localhost'
    const assignment = await requestRelayAssignment({
      directorUrl: 'http://localhost',
      relayToken: 'relay-token',
      relayHostId: 'host-under-test',
      fetch: fakeDirector({ ...assignmentAnswer({ authOrigin: origin }), cellUrl: origin }).fetch,
      assignRateGate: new RelayAssignRateGate()
    })
    expect(assignment.cellUrl).toBe(origin)
    expect('authOrigin' in assignment).toBe(false)
  })
})

describe('requestRelayAssignment front-door fallback', () => {
  const DOOR = 'https://door.director.example.test'

  // The director: unreachable (throws) or a status; the door: the given answer.
  function route(director: Response | null, door: () => Response) {
    const asked: string[] = []
    const fetch: typeof globalThis.fetch = async (url) => {
      const origin = new URL(String(url)).origin
      asked.push(origin)
      if (origin === DIRECTOR_URL) {
        if (!director) {
          throw new TypeError('fetch failed')
        }
        return director
      }
      return door()
    }
    return { fetch, asked }
  }
  const json = (
    body: Record<string, unknown>,
    status = 200,
    headers: Record<string, string> = {}
  ) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers }
    })
  const ask = (
    fetch: typeof globalThis.fetch,
    isCurrent?: () => boolean,
    assignRateGate = new RelayAssignRateGate()
  ) =>
    requestRelayAssignment({
      directorUrl: DIRECTOR_URL,
      relayToken: 'relay-token',
      relayHostId: 'host-under-test',
      fetch,
      isCurrent,
      assignRateGate,
      fallbackOrigin: DOOR
    })

  it('uses an answer that names the door itself', async () => {
    const r = route(null, () => json(assignmentAnswer({ cellUrl: DOOR, authOrigin: DOOR })))
    expect(await ask(r.fetch)).toEqual(assignmentAnswer({ cellUrl: DOOR, authOrigin: DOOR }))
    expect(r.asked).toEqual([DIRECTOR_URL, DOOR])
  })

  it('never asks the door after a director status', async () => {
    for (const status of [401, 503]) {
      const r = route(new Response(null, { status }), () =>
        json(assignmentAnswer({ cellUrl: DOOR }))
      )
      await expect(ask(r.fetch)).rejects.toMatchObject({ statusCode: status })
      expect(r.asked).toEqual([DIRECTOR_URL])
    }
  })

  it('rejects a door answer naming another origin, authOrigin or alternates: the director error stands', async () => {
    const elsewhere = 'https://elsewhere.example.test'
    for (const answer of [
      assignmentAnswer({ cellUrl: elsewhere, authOrigin: elsewhere }),
      assignmentAnswer({ cellUrl: DOOR, alternateCellUrls: [elsewhere], authOrigin: elsewhere }),
      assignmentAnswer({ cellUrl: DOOR, alternateCellUrls: [elsewhere] })
    ]) {
      await expect(ask(route(null, () => json(answer)).fetch)).rejects.toThrow('fetch failed')
    }
  })

  it('keeps the director error for a door refusal, but honours its Retry-After pause', async () => {
    await expect(ask(route(null, () => json({ error: 'not_here' }, 404)).fetch)).rejects.toThrow(
      'fetch failed'
    )
    const paused = await ask(
      route(null, () => json({ error: 'x' }, 503, { 'retry-after': '5' })).fetch
    ).catch((error: unknown) => error)
    expect(paused).toBeInstanceOf(RelayHttpError)
    expect(paused).toMatchObject({ statusCode: 503, retryAfterMs: 5_000 })
  })

  it('a caller superseded before the fallback is aborted, never asked at the door', async () => {
    let current = true
    const r = route(null, () => json(assignmentAnswer({ cellUrl: DOOR })))
    const fetch: typeof globalThis.fetch = async (url, init) => {
      current = false
      return r.fetch(url, init)
    }
    await expect(ask(fetch, () => current)).rejects.toBeInstanceOf(RelayAssignAbortedError)
    expect(r.asked).toEqual([DIRECTOR_URL])
  })

  it('a door Retry-After paces the next ask only when that pause is the answer surfaced', async () => {
    const pacedNext = async (door: () => Response): Promise<unknown> => {
      const gate = new RelayAssignRateGate()
      await ask(route(null, door).fetch, undefined, gate).catch(() => {})
      const next = route(null, () => json(assignmentAnswer({ cellUrl: DOOR })))
      const asked = ask(next.fetch, undefined, gate).catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(6_000)
      return asked
    }
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    // A refusal that keeps the director's error (404, 500) leaves only the gate's own interval.
    for (const status of [404, 500]) {
      expect(await pacedNext(() => json({ error: 'x' }, status, { 'retry-after': '120' }))).toEqual(
        assignmentAnswer({ cellUrl: DOOR })
      )
    }
    expect(
      await pacedNext(() => json({ error: 'x' }, 503, { 'retry-after': '120' }))
    ).toMatchObject({ statusCode: 429, message: 'relay_assignment_locally_paced_429' })
  })
})
