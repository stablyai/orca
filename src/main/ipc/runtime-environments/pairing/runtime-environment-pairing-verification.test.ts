import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  classifyPairingVerificationError,
  verifyAndAddRuntimeEnvironmentFromPairingCode
} from './runtime-environment-pairing-verification'

describe('pairing verification cancellation', () => {
  const dirs: string[] = []
  afterEach(() => {
    dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  })

  it('classifies an AbortError as cancelled, not a connection failure', () => {
    const abortError = Object.assign(new Error('The operation was aborted.'), {
      name: 'AbortError'
    })
    expect(classifyPairingVerificationError(abortError, 'office:1')).toMatchObject({
      ok: false,
      kind: 'cancelled'
    })

    const controller = new AbortController()
    controller.abort()
    expect(
      classifyPairingVerificationError(new Error('socket closed'), 'office:1', controller.signal)
    ).toMatchObject({ ok: false, kind: 'cancelled' })
  })

  it('returns cancelled and persists nothing when aborted before verification starts', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-pairing-cancel-'))
    dirs.push(userDataPath)
    const controller = new AbortController()
    controller.abort()
    const stages: string[] = []
    const result = await verifyAndAddRuntimeEnvironmentFromPairingCode(
      userDataPath,
      { name: 'Office Mac', pairingCode: 'orca://pair?code=whatever', allowLoopback: true },
      { signal: controller.signal, onStage: (stage) => stages.push(stage) }
    )
    expect(result).toMatchObject({ ok: false, kind: 'cancelled' })
    expect(stages).not.toContain('saving')
    expect(await listEnvironments(userDataPath)).toEqual([])
  })
})
