import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { runWithKeyEnv } from './api-keys-handlers'

const KEY = 'sk-run-test-Q7w9e1r3t5y7'

function capture(): { stream: PassThrough; text: () => string } {
  const stream = new PassThrough()
  const chunks: Buffer[] = []
  stream.on('data', (chunk: Buffer) => chunks.push(chunk))
  return { stream, text: () => Buffer.concat(chunks).toString() }
}

describe('runWithKeyEnv', () => {
  it('gives the child the key in env and scrubs every copy it prints, on both streams', async () => {
    const out = capture()
    const err = capture()
    const script = [
      'const v = process.env.WEATHER_KEY',
      'process.stdout.write("len=" + v.length + " val=" + v + "\\n")',
      'process.stderr.write(v.slice(0, 5)); setTimeout(() => process.stderr.write(v.slice(5) + "\\n"), 20)'
    ].join(';')
    const code = await runWithKeyEnv(
      [process.execPath, '-e', script],
      { WEATHER_KEY: KEY },
      process.cwd(),
      {
        stdout: out.stream,
        stderr: err.stream
      }
    )
    expect(code).toBe(0)
    expect(out.text()).toBe(`len=${KEY.length} val=[redacted]\n`)
    expect(err.text()).toBe('[redacted]\n')
  })

  it("passes the child's exit code through", async () => {
    const out = capture()
    const code = await runWithKeyEnv(
      [process.execPath, '-e', 'process.exit(7)'],
      { K: KEY },
      process.cwd(),
      {
        stdout: out.stream,
        stderr: out.stream
      }
    )
    expect(code).toBe(7)
  })

  it('returns 127 for a program that does not exist', async () => {
    const err = capture()
    const code = await runWithKeyEnv(['orca-no-such-program-xyz'], { K: KEY }, process.cwd(), {
      stdout: err.stream,
      stderr: err.stream
    })
    expect(code).toBe(127)
    expect(err.text()).toContain('could not start orca-no-such-program-xyz')
    expect(err.text()).not.toContain(KEY)
  })
})
