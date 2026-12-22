import { describe, expect, it } from 'vitest'
import {
  createErrorLog,
  describeCdpError,
  findMachineDataLeaks,
  parseSmokeArgs
} from './quibo-cdp-smoke.mjs'
import { listTargets, pickPageTarget, waitForPageTarget } from './quibo-cdp-smoke-targets.mjs'

describe('CDP target discovery', () => {
  it('picks the app page and skips devtools, workers and targets without a socket', () => {
    const targets = [
      { type: 'service_worker', url: 'app://x', webSocketDebuggerUrl: 'ws://sw' },
      { type: 'page', url: 'devtools://devtools/inspector.html', webSocketDebuggerUrl: 'ws://dt' },
      { type: 'page', url: 'app://quibo/index.html' },
      { type: 'page', url: 'app://quibo/index.html', webSocketDebuggerUrl: 'ws://app' }
    ]
    expect(pickPageTarget(targets, 9229).webSocketDebuggerUrl).toBe('ws://app')
  })

  it('names the port when no page target exists', () => {
    expect(() => pickPageTarget([{ type: 'browser' }], 9333)).toThrow(/CDP port 9333/)
  })

  it('reports an unreachable port and a non-OK response with the port', async () => {
    const refused = () => Promise.reject(new Error('ECONNREFUSED'))
    await expect(listTargets(9229, refused)).rejects.toThrow(
      /could not reach CDP on port 9229.*--remote-debugging-port=9229/
    )
    const notOk = () => Promise.resolve({ ok: false, status: 500 })
    await expect(listTargets(9229, notOk)).rejects.toThrow(/HTTP 500/)
  })

  it('waits through a closed port and an empty target list until the app page exists', async () => {
    const page = { type: 'page', url: 'app://quibo', webSocketDebuggerUrl: 'ws://app' }
    const answers = [null, [], [page]]
    const coldStart = async () => {
      const targets = answers.shift()
      if (!targets) {
        throw new Error('ECONNREFUSED')
      }
      return { ok: true, json: async () => targets }
    }
    await expect(waitForPageTarget(9229, 5000, coldStart)).resolves.toEqual(page)
  })
})

describe('CDP error aggregation', () => {
  it('keeps uncaught exceptions, console.error and error-level log entries, and ignores warnings', () => {
    const log = createErrorLog()
    const cases = [
      [
        'Runtime.exceptionThrown',
        { exceptionDetails: { exception: { description: 'TypeError: boom' } } }
      ],
      [
        'Runtime.consoleAPICalled',
        { type: 'error', args: [{ value: 'failed' }, { value: { id: 3 } }] }
      ],
      ['Log.entryAdded', { entry: { level: 'error', text: 'net::ERR_FAILED' } }],
      ['Runtime.consoleAPICalled', { type: 'warning', args: [{ value: 'ignored' }] }],
      ['Runtime.consoleAPICalled', { type: 'log', args: [{ value: 'ignored' }] }]
    ]
    for (const [method, params] of cases) {
      const message = describeCdpError(method, params)
      if (message) {
        log.add(message, 'Board')
      }
    }
    expect(log.entries).toEqual([
      { step: 'Board', message: 'uncaught exception: TypeError: boom' },
      { step: 'Board', message: 'console.error: failed {"id":3}' },
      { step: 'Board', message: 'log error: net::ERR_FAILED' }
    ])
  })
})

describe('real machine data guard', () => {
  const machine = ['/Users/jane', 'Janes-Mac-mini.local', 'Jane’s Mac mini']

  it('flags the home path, computer name and email addresses, and passes synthetic values', () => {
    const name = ['this computer’s name or home path']
    expect(findMachineDataLeaks('Folder /Users/jane/orca', machine)).toEqual(name)
    expect(findMachineDataLeaks('JANE’S MAC MINI', machine)).toEqual(name)
    expect(findMachineDataLeaks('Signed in as jane@corp.io', machine)).toEqual(['an email address'])
    expect(findMachineDataLeaks('smoke-mac /Users/smoke/orca smoke@example.com', machine)).toEqual(
      []
    )
  })
})

describe('smoke arguments', () => {
  it('defaults to port 9229 and rejects an out-of-range port', () => {
    expect(parseSmokeArgs([])).toEqual({
      port: 9229,
      outDir: undefined,
      settleMs: 800,
      appTimeoutMs: 240000,
      readyTimeoutMs: 30000,
      machines: 1,
      notion: false
    })
    expect(() => parseSmokeArgs(['--port', '70000'])).toThrow(/--port/)
  })
})
