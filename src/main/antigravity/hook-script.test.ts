import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { readSpoolFile } from '../../shared/agent-hook-listener/transport/agent-hook-spool'
import { writeEndpointFile } from '../../shared/agent-hook-listener/transport/endpoint-publication'
import { getAntigravityPosixManagedCommand } from './hook-command'
import { ANTIGRAVITY_EVENTS } from './hook-events'
import { getManagedScript } from './hook-script'

const SECRET_TOKEN = 'hook-tok-async-test-1234567890'
const SECRET_LAUNCH = 'launch-tok-async-test-0987654321'
const PANE_KEY = 'tab-1:pane-antigravity-async'

type ReceivedRequest = {
  url: string
  headers: IncomingHttpHeaders
  body: string
  abortedBeforeRelease: boolean
}

describe.skipIf(process.platform === 'win32')('Antigravity POSIX hook script delivery', () => {
  let workDir: string
  let scriptPath: string
  let endpointDir: string
  let endpointFile: string
  let fakeBin: string
  let argvLog: string
  let server: Server
  let port: number
  let received: ReceivedRequest[]
  let holdResponseUntil: Promise<void> | null
  let onRequestReceived: ((request: ReceivedRequest) => void) | null

  beforeEach(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'orca-antigravity-hook-'))
    scriptPath = join(workDir, 'antigravity-hook.sh')
    writeFileSync(scriptPath, getManagedScript('posix'), { mode: 0o700 })

    const realCurl = spawnSync('which', ['curl'], { encoding: 'utf8' }).stdout.trim()
    fakeBin = join(workDir, 'bin')
    mkdirSync(fakeBin)
    argvLog = join(workDir, 'curl-argv.log')
    writeFileSync(
      join(fakeBin, 'curl'),
      `#!/bin/sh\nfor a in "$@"; do printf '[%s] ' "$a" >> "${argvLog}"; done\nprintf '\\n' >> "${argvLog}"\nexec "${realCurl}" "$@"\n`,
      { mode: 0o755 }
    )

    received = []
    holdResponseUntil = null
    onRequestReceived = null

    server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const record: ReceivedRequest = {
          url: req.url ?? '',
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
          abortedBeforeRelease: false
        }
        const gate = holdResponseUntil
        const finish = (): void => {
          if (res.destroyed) {
            record.abortedBeforeRelease = true
          }
          received.push(record)
          onRequestReceived?.(record)
          if (!res.destroyed && !res.writableEnded) {
            res.writeHead(204).end()
          }
        }
        if (gate) {
          let released = false
          res.once('close', () => {
            if (!released) {
              record.abortedBeforeRelease = true
            }
          })
          void gate.then(() => {
            released = true
            finish()
          })
          return
        }
        finish()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('Expected loopback port')
    }
    port = addr.port

    endpointDir = join(workDir, 'agent-hooks')
    endpointFile = join(endpointDir, 'endpoint.env')
    expect(
      writeEndpointFile(endpointDir, endpointFile, {
        port,
        token: SECRET_TOKEN,
        env: 'test',
        version: '1',
        transport: 'raw-json-v1'
      })
    ).toBe(true)
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(workDir, { recursive: true, force: true })
  })

  function baseEnv(
    eventName: string,
    overrides: Record<string, string | undefined> = {}
  ): Record<string, string> {
    const env: Record<string, string | undefined> = {
      PATH: `${fakeBin}:/usr/bin:/bin`,
      HOME: workDir,
      TMPDIR: workDir,
      ORCA_PANE_KEY: PANE_KEY,
      ORCA_TAB_ID: 'tab-1',
      ORCA_AGENT_LAUNCH_TOKEN: SECRET_LAUNCH,
      ORCA_WORKTREE_ID: 'wt-1',
      ORCA_AGENT_HOOK_PORT: String(port),
      ORCA_AGENT_HOOK_TOKEN: SECRET_TOKEN,
      ORCA_AGENT_HOOK_ENV: 'test',
      ORCA_AGENT_HOOK_VERSION: '1',
      ORCA_ANTIGRAVITY_EVENT: eventName,
      ...overrides
    }
    return Object.fromEntries(
      Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    )
  }

  function waitForRequest(timeoutMs = 5000): Promise<ReceivedRequest> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        onRequestReceived = null
        reject(new Error('Timed out waiting for background hook POST'))
      }, timeoutMs)
      onRequestReceived = (request) => {
        clearTimeout(timer)
        onRequestReceived = null
        resolve(request)
      }
    })
  }

  it('detaches high-frequency tool events after stdout and stdin capture, closing inherited FDs while delivering asynchronously off argv', async () => {
    expect(spawnSync('/bin/sh', ['-n', scriptPath], { encoding: 'utf8' }).status).toBe(0)

    const cases: { eventName: string; expectedStdout: string; withEndpoint: boolean }[] = [
      { eventName: 'PreToolUse', expectedStdout: '', withEndpoint: true },
      { eventName: 'PostToolUse', expectedStdout: '{}\n', withEndpoint: false },
      { eventName: 'PostToolUseFailure', expectedStdout: '{}\n', withEndpoint: true },
      { eventName: 'PostToolBatch', expectedStdout: '{}\n', withEndpoint: false }
    ]

    for (const testCase of cases) {
      writeFileSync(argvLog, '')
      const payload = JSON.stringify({ event: testCase.eventName, tool: 'shell' })

      let releaseServer!: () => void
      holdResponseUntil = new Promise<void>((resolve) => {
        releaseServer = resolve
      })
      const requestPromise = waitForRequest()

      let fd3Closed = false
      const runResult = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
        (resolve, reject) => {
          const child = spawn('/bin/sh', [scriptPath], {
            env: baseEnv(testCase.eventName, {
              ORCA_AGENT_HOOK_ENDPOINT: testCase.withEndpoint ? endpointFile : undefined
            }),
            stdio: ['pipe', 'pipe', 'pipe', 'pipe']
          })
          const stdout: Buffer[] = []
          const stderr: Buffer[] = []
          child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
          child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
          const fd3 = child.stdio[3]
          if (fd3 && 'resume' in fd3) {
            fd3.on('end', () => {
              fd3Closed = true
            })
            fd3.resume()
          }
          child.on('error', reject)
          child.on('close', (code) => {
            // Release the held HTTP response only after the hook and all inherited pipes close.
            releaseServer()
            resolve({
              code,
              stdout: Buffer.concat(stdout).toString('utf8'),
              stderr: Buffer.concat(stderr).toString('utf8')
            })
          })
          child.stdin.end(payload)
        }
      )

      const request = await requestPromise
      expect(runResult.code, testCase.eventName).toBe(0)
      expect(runResult.stdout, testCase.eventName).toBe(testCase.expectedStdout)
      expect(runResult.stderr, testCase.eventName).toBe('')
      expect(fd3Closed, testCase.eventName).toBe(true)
      // If the hook had waited for curl or held stdout/stderr/FD3 open, curl would have timed out before releaseServer().
      expect(request.abortedBeforeRelease, testCase.eventName).toBe(false)
      expect(request.url).toBe('/hook/antigravity')
      expect(request.headers['x-orca-agent-hook-token']).toBe(SECRET_TOKEN)

      const form = new URLSearchParams(request.body)
      expect(form.get('hook_event_name')).toBe(testCase.eventName)
      expect(form.get('paneKey')).toBe(PANE_KEY)
      expect(form.get('launchToken')).toBe(SECRET_LAUNCH)
      expect(form.get('payload')).toBe(payload)

      const argv = readFileSync(argvLog, 'utf8')
      expect(argv).not.toContain(SECRET_TOKEN)
      expect(argv).not.toContain(SECRET_LAUNCH)
    }
  })

  it('drains a large stdin payload and returns immediately via the managed wrapper command without blocking on open stdin', async () => {
    const preToolEvent = ANTIGRAVITY_EVENTS.find((event) => event.eventName === 'PreToolUse')!
    const managedCommand = getAntigravityPosixManagedCommand(scriptPath, preToolEvent)
    const largePayload = JSON.stringify({
      hook_event_name: 'PreToolUse',
      tool_output: 'x'.repeat(200_000)
    })

    let releaseServer!: () => void
    holdResponseUntil = new Promise<void>((resolve) => {
      releaseServer = resolve
    })
    const requestPromise = waitForRequest()

    const stdinErrors: Error[] = []
    const runResult = await new Promise<{ code: number | null; stdout: string }>(
      (resolve, reject) => {
        const child = spawn('/bin/sh', ['-c', managedCommand], {
          env: baseEnv('PreToolUse', {
            ORCA_AGENT_HOOK_ENDPOINT: endpointFile,
            ORCA_ANTIGRAVITY_EVENT: undefined
          }),
          stdio: ['pipe', 'pipe', 'pipe']
        })
        const stdout: Buffer[] = []
        child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
        child.stdin.on('error', (error) => stdinErrors.push(error))
        child.on('error', reject)
        child.on('close', (code) => {
          releaseServer()
          resolve({ code, stdout: Buffer.concat(stdout).toString('utf8') })
        })
        // Write complete JSON and keep stdin open, matching agy's stdinMayStayOpen contract.
        child.stdin.write(largePayload)
      }
    )

    const request = await requestPromise
    expect(runResult.code).toBe(0)
    expect(runResult.stdout).toBe('')
    expect(stdinErrors).toEqual([])
    expect(request.abortedBeforeRelease).toBe(false)
    const form = new URLSearchParams(request.body)
    expect(form.get('payload')).toBe(largePayload)
    expect(form.get('hook_event_name')).toBe('PreToolUse')
    expect(JSON.parse(form.get('agentProcess') ?? '{}')).toMatchObject({ pid: process.pid })
  })

  it('keeps Stop, PreInvocation, and PostInvocation synchronous and spools turn-boundary events on failure', async () => {
    const syncCases: { eventName: string; expectedStdout: string }[] = [
      { eventName: 'Stop', expectedStdout: '{"decision":""}\n' },
      { eventName: 'PreInvocation', expectedStdout: '{}\n' },
      { eventName: 'PostInvocation', expectedStdout: '{}\n' }
    ]

    for (const testCase of syncCases) {
      const before = received.length
      const payload = JSON.stringify({ event: testCase.eventName })
      const runResult = await new Promise<{
        code: number | null
        stdout: string
        receivedAtClose: number
      }>((resolve, reject) => {
        const child = spawn('/bin/sh', [scriptPath], {
          env: baseEnv(testCase.eventName, { ORCA_AGENT_HOOK_ENDPOINT: endpointFile }),
          stdio: ['pipe', 'pipe', 'pipe']
        })
        const stdout: Buffer[] = []
        child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
        child.on('error', reject)
        child.on('close', (code) =>
          resolve({
            code,
            stdout: Buffer.concat(stdout).toString('utf8'),
            receivedAtClose: received.length
          })
        )
        child.stdin.end(payload)
      })

      expect(runResult.code, testCase.eventName).toBe(0)
      expect(runResult.stdout, testCase.eventName).toBe(testCase.expectedStdout)
      expect(runResult.receivedAtClose, testCase.eventName).toBe(before + 1)
    }

    // Missing hook port triggers synchronous spooling for Stop, never for PreToolUse.
    const spoolEndpoint = join(workDir, 'spool-test', 'endpoint.env')
    mkdirSync(join(workDir, 'spool-test'), { recursive: true })
    writeFileSync(spoolEndpoint, '')

    const runWithMissingPort = (eventName: string, payload: string): Promise<number | null> =>
      new Promise((resolve, reject) => {
        const child = spawn('/bin/sh', [scriptPath], {
          env: baseEnv(eventName, {
            ORCA_AGENT_HOOK_ENDPOINT: spoolEndpoint,
            ORCA_AGENT_HOOK_PORT: ''
          }),
          stdio: ['pipe', 'pipe', 'pipe']
        })
        child.on('error', reject)
        child.on('close', resolve)
        child.stdin.end(payload)
      })

    expect(await runWithMissingPort('PreToolUse', '{"tool":"shell"}')).toBe(0)
    expect(await runWithMissingPort('Stop', '{"reason":"done"}')).toBe(0)
    const spoolDir = join(workDir, 'spool-test', 'spool')
    const [spoolFile] = readdirSync(spoolDir)
    const { records } = readSpoolFile(join(spoolDir, spoolFile))
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      hookEventName: 'Stop',
      paneKey: PANE_KEY,
      source: 'antigravity',
      payload: { reason: 'done' }
    })
  })
})
