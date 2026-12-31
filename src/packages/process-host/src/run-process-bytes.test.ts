import { describe, expect, it } from 'vitest'
import { runProcess, runProcessSync } from './run-process'

describe('process byte capture', () => {
  it('preserves invalid UTF-8 and NUL bytes in async and sync capture', async () => {
    const spec = {
      program: process.execPath,
      args: [
        '-e',
        'process.stdout.write(Buffer.from([0,255,254,128,65]));process.stderr.write(Buffer.from([128,255,0,10]))'
      ],
      captureStdoutAsBytes: true,
      captureStderrAsBytes: true
    }
    for (const result of [await runProcess(spec), runProcessSync(spec)]) {
      expect(result).toMatchObject({ code: 0, stdout: '', stderr: '', outputTruncated: false })
      expect(result.stdoutBytes).toEqual(Buffer.from([0, 255, 254, 128, 65]))
      expect(result.stderrBytes).toEqual(Buffer.from([128, 255, 0, 10]))
    }
  })

  it('stops an overflowing producer before its normal timeout', async () => {
    const result = await runProcess({
      program: process.execPath,
      args: ['-e', 'process.stdout.write(Buffer.alloc(1000)); setInterval(() => {}, 1000)'],
      captureStdoutAsBytes: true,
      killOnOutputLimit: true,
      maxOutputBytes: 50,
      terminationBarrier: true,
      timeoutMs: 10_000
    })
    expect(result).toMatchObject({
      outputTruncated: true,
      stdoutTruncated: true,
      stderrTruncated: false,
      timedOut: false,
      stdout: ''
    })
    expect(result.stdoutBytes).toEqual(Buffer.alloc(50))
    expect(result.code === 0 && result.signal === null).toBe(false)
  })

  it.each([
    [
      'keeps the answer of a tool that ended while this thread was stuck',
      `process.stdout.write('whole'); process.exitCode = 113`,
      { code: 113, signal: null, stdout: 'whole', timedOut: false, outputTruncated: false }
    ],
    [
      'reports a timeout for a tool it had to stop after being stuck',
      `process.stdout.write('half'); setInterval(() => {}, 1000)`,
      { stdout: 'half', timedOut: true }
    ]
  ])('%s', async (_name, tool, expected) => {
    const program = process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath
    const stuckParent = `
      const { runProcess } = require('./run-process.ts')
      runProcess({ program: process.execPath, args: ['-e', ${JSON.stringify(tool)}], timeoutMs: 1000 })
        .then(result => console.log(JSON.stringify(result)))
      // Stuck in setImmediate: Node then reads its timers before finished children.
      setImmediate(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000))
    `
    const parent = await runProcess({
      program,
      args: ['--require', require.resolve('tsx/cjs'), '-e', stuckParent],
      cwd: __dirname,
      timeoutMs: 20_000
    })
    expect(parent.code, parent.stderr).toBe(0)
    expect(JSON.parse(parent.stdout)).toMatchObject(expected)
  })
})
