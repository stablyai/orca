import { describe, expect, it } from 'vitest'
import * as z from 'zod'
import { formatUpdateFailure } from '../../diagnostics/mobile-web-shell-update-failure-copy'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { markRpcNotSent } from '../../transport/rpc/rpc-not-sent'
import {
  MOBILE_WEB_BUNDLE_FETCH_REFUSALS,
  MobileWebBundleFetchError
} from '../../transport/web-bundle/mobile-web-bundle-fetch-refusal'
import { createFakeGenerationFileSystem } from '../generations/generation-file-system-fake'
import {
  appendUpdateFailure,
  readUpdateFailureLog,
  recordUpdateFailureIn
} from '../generations/mobile-web-shell-update-failure-log'
import {
  MOBILE_WEB_SHELL_UPDATE_FAILURE_REASONS,
  readFailureSide,
  updateFailureCauseOf,
  type MobileWebShellUpdateFailure
} from './mobile-web-shell-update-failure'

const BUILD_A = 'a'.repeat(64)
const BUILD_B = 'b'.repeat(64)

function failure(
  overrides: Partial<MobileWebShellUpdateFailure> = {}
): MobileWebShellUpdateFailure {
  return {
    hostId: 'host-a',
    at: 1_000,
    reason: 'cache-write-failed',
    hostCode: null,
    offeredBuildId: BUILD_B,
    cachedBuildId: BUILD_A,
    outcome: 'commit-failed',
    wall: null,
    savedVersion: 'kept',
    ...overrides
  }
}

describe('update failure classification', () => {
  it('T-C1: each reason maps to its side', () => {
    const transport = ['no-connection', 'connection-lost', 'not-sent']
    for (const reason of MOBILE_WEB_SHELL_UPDATE_FAILURE_REASONS) {
      expect([reason, readFailureSide(reason)]).toEqual([
        reason,
        transport.includes(reason) ? 'transport' : 'bundle'
      ])
    }
    for (const refusal of MOBILE_WEB_BUNDLE_FETCH_REFUSALS) {
      expect(readFailureSide(refusal)).toBe('bundle')
    }
  })

  it('T-C1: only the producer mark makes not-sent; unknown stays bundle-side', () => {
    expect(updateFailureCauseOf(markRpcNotSent(new Error('Connection closed')))).toEqual({
      reason: 'not-sent',
      hostCode: null
    })
    // Same text, no mark: never matched by message.
    expect(updateFailureCauseOf(new Error('Connection closed'))).toEqual({
      reason: 'unrecognised-error',
      hostCode: null
    })
    expect(
      updateFailureCauseOf(markRpcNotSent(markRpcDeliveryUnknown(new Error('Connection closed'))))
    ).toEqual({ reason: 'connection-lost', hostCode: null })
    const refusal = new MobileWebBundleFetchError('asset-checksum-mismatch', 'mismatch')
    expect(updateFailureCauseOf(refusal)).toEqual({
      reason: 'asset-checksum-mismatch',
      hostCode: null
    })
  })
})

describe('commit-failed diagnostics', () => {
  it('T-D45b: the schema accepts the outcome with its saved version and drops every inconsistent entry', async () => {
    const fs = createFakeGenerationFileSystem()
    const valid = [
      failure(),
      failure({ savedVersion: 'none', cachedBuildId: null }),
      failure({ savedVersion: 'unknown', cachedBuildId: null })
    ]
    const invalid = [
      failure({ savedVersion: undefined }),
      failure({ savedVersion: 'kept', cachedBuildId: null }),
      failure({ savedVersion: 'none' }),
      failure({ savedVersion: 'unknown' }),
      failure({ outcome: 'opened-cached' })
    ]
    await fs.writeText(`${fs.rootUri}/update-failures.json`, JSON.stringify([...valid, ...invalid]))
    expect(await readUpdateFailureLog(fs)).toEqual(valid)
  })

  it('T-D45c: entries written by older builds still read beside new ones', async () => {
    const fs = createFakeGenerationFileSystem()
    const older = failure({
      outcome: 'opened-cached',
      savedVersion: undefined,
      reason: 'connection-lost'
    })
    const { savedVersion: _omitted, ...olderEntry } = older
    await fs.writeText(
      `${fs.rootUri}/update-failures.json`,
      JSON.stringify([olderEntry, failure({ at: 2_000 })])
    )
    const read = await readUpdateFailureLog(fs)
    expect(read).toHaveLength(2)
    expect(read[0]).toEqual(olderEntry)
  })

  it('T-D45c: an older reader (the base schema) drops only the new entries', async () => {
    const fs = createFakeGenerationFileSystem()
    await recordUpdateFailureIn(
      fs,
      failure({ outcome: 'opened-cached', savedVersion: undefined, reason: 'connection-lost' })
    )
    await recordUpdateFailureIn(fs, failure({ at: 2_000 }))
    const raw: unknown[] = JSON.parse(
      (await fs.readText(`${fs.rootUri}/update-failures.json`)) ?? '[]'
    )
    // The base build's strict entry schema, as an older reader parses it one entry at a time.
    const BaseEntry = z
      .object({
        hostId: z.string(),
        at: z.number(),
        reason: z.string(),
        hostCode: z.string().nullable(),
        offeredBuildId: z.string().nullable(),
        cachedBuildId: z.string().nullable(),
        outcome: z.enum([
          'opened-cached',
          'native-route',
          'route-unavailable',
          'wall',
          'failed',
          'waiting'
        ]),
        wall: z.string().nullable()
      })
      .strict()
    const baseReadable = raw.filter((entry) => BaseEntry.safeParse(entry).success)
    expect(baseReadable).toHaveLength(1)
  })

  it('keeps five records per host', () => {
    let entries: MobileWebShellUpdateFailure[] = []
    for (let index = 0; index < 7; index += 1) {
      entries = appendUpdateFailure(entries, failure({ at: index }))
    }
    expect(entries.map((entry) => entry.at)).toEqual([2, 3, 4, 5, 6])
  })

  it('T-D45a / T-D45e: kept, none and unknown read truthfully, and malformed content never says none', () => {
    const line = (overrides: Partial<MobileWebShellUpdateFailure>) =>
      formatUpdateFailure(failure(overrides), 'Desk', 1_000)
    expect(line({})).toContain('kept the saved version (generation aaaaaaaa')
    expect(line({ savedVersion: 'none', cachedBuildId: null })).toContain(
      'no saved version is left'
    )
    expect(line({ savedVersion: 'unknown', cachedBuildId: null })).toContain('was not checked')
    expect(line({ cachedBuildId: null })).toContain('kept the saved version.')
    const malformed = line({ savedVersion: undefined })
    expect(malformed).toContain('was not checked')
    expect(malformed).not.toContain('no saved version')
  })

  it('X4: not-sent reads as a request that never reached the host', () => {
    expect(
      formatUpdateFailure(
        failure({ reason: 'not-sent', outcome: 'opened-cached', savedVersion: undefined }),
        'Desk',
        1_000
      )
    ).toContain('the request was not sent to the host')
  })
})
