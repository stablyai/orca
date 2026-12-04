// Pure receipt-parsing tests: no processes are spawned. A fixture-only pid must gain its
// launch-time fingerprint from child-pids.json, while a pid with no fingerprint in either
// receipt must remain unkillable (the fail-closed boundary the real-process gate relies on).
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readOwnedPidReceipt } from './doubao-worker-test-harness'

function receiptDir(): string {
  return mkdtempSync(join(tmpdir(), 'orca-doubao-receipt-'))
}

function writeAdapter(dir: string, fingerprints: Record<string, number | null>): void {
  writeFileSync(
    join(dir, 'adapter-pid.json'),
    JSON.stringify({ adapterPid: 100, shellPid: 200, runToken: 'run-mine', fingerprints })
  )
}

describe('owned-pid receipt fingerprints', () => {
  it('merges a fixture-recorded launch-time fingerprint into the adapter receipt', () => {
    const dir = receiptDir()
    writeAdapter(dir, { '100': 111, '200': 222 })
    writeFileSync(
      join(dir, 'child-pids.json'),
      JSON.stringify({ pid: 300, ppid: 200, mode: 'hang', runToken: 'run-mine', fingerprints: { '300': 333 } })
    )

    const receipt = readOwnedPidReceipt(dir)
    expect(receipt.state).toBe('ok')
    if (receipt.state !== 'ok') return
    expect(receipt.fixturePid).toBe(300)
    expect(receipt.runToken).toBe('run-mine')
    expect(receipt.fingerprints).toEqual({ '100': 111, '200': 222, '300': 333 })
  })

  it('keeps a pid without any fingerprint absent from the identity map (no kill authority)', () => {
    const dir = receiptDir()
    writeAdapter(dir, { '100': 111, '200': 222 })
    writeFileSync(
      join(dir, 'child-pids.json'),
      JSON.stringify({ pid: 300, ppid: 200, mode: 'hang', runToken: 'run-mine' })
    )

    const receipt = readOwnedPidReceipt(dir)
    expect(receipt.state).toBe('ok')
    if (receipt.state !== 'ok') return
    expect(receipt.fixturePid).toBe(300)
    expect(receipt.fingerprints['300']).toBeUndefined()
    expect(receipt.fingerprints).toEqual({ '100': 111, '200': 222 })
  })

  it('prefers the adapter-recorded identity when both receipts name the same pid', () => {
    const dir = receiptDir()
    writeAdapter(dir, { '100': 111, '200': 222 })
    writeFileSync(
      join(dir, 'child-pids.json'),
      JSON.stringify({ pid: 200, ppid: 100, runToken: 'run-mine', fingerprints: { '200': 999 } })
    )

    const receipt = readOwnedPidReceipt(dir)
    expect(receipt.state).toBe('ok')
    if (receipt.state !== 'ok') return
    expect(receipt.fingerprints['200']).toBe(222)
  })
})
