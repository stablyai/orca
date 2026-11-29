import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveDiagnosticTokenEndpoint } from './diagnostic-upload-endpoint'
import {
  deleteDiagnosticBundle,
  getDiagnosticsStatus,
  initObservability,
  resolveObservabilityConsent,
  shutdownObservability,
  uploadDiagnosticBundle
} from './index'
import { startSpan } from './tracer'

const ENV = [
  'CI',
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'CIRCLECI',
  'TRAVIS',
  'BUILDKITE',
  'JENKINS_URL',
  'TEAMCITY_VERSION',
  'DO_NOT_TRACK',
  'ORCA_TELEMETRY_DISABLED',
  'ORCA_DIAGNOSTICS_DISABLED',
  'ORCA_DIAGNOSTICS_TOKEN_URL'
]

afterEach(async () => {
  vi.unstubAllEnvs()
  await shutdownObservability()
})

describe('diagnostic uploads', () => {
  it('keeps local diagnostics enabled while remote upload resolves to no endpoint', async () => {
    for (const name of ENV) {
      vi.stubEnv(name, '')
    }
    vi.stubEnv('ORCA_DIAGNOSTICS_TOKEN_URL', 'https://orca.dev/diagnostics/token')
    Object.assign(globalThis, {
      ORCA_DIAGNOSTICS_TOKEN_URL: 'https://orca.dev/diagnostics/token'
    })

    expect(resolveDiagnosticTokenEndpoint()).toBeNull()
    expect(resolveObservabilityConsent()).toMatchObject({
      localFileEnabled: true,
      bundleEnabled: true,
      uploadEnabled: false
    })

    const directory = await mkdtemp(join(tmpdir(), 'kairo-observability-'))
    const traceFilePath = join(directory, 'main.trace.ndjson')
    try {
      initObservability({ traceFilePath })
      expect(getDiagnosticsStatus()).toMatchObject({
        localFileEnabled: true,
        bundleEnabled: true,
        uploadEnabled: false
      })
      const span = startSpan('test.local-observability')
      span.end()
      await shutdownObservability()
      expect(existsSync(traceFilePath)).toBe(true)

      await expect(
        uploadDiagnosticBundle({
          tokenEndpoint: 'https://orca.dev/diagnostics/token',
          payload: '{}\n',
          bundleSubmissionId: 'submission'
        })
      ).rejects.toThrow('not configured')
      await expect(
        deleteDiagnosticBundle({
          tokenEndpoint: 'https://orca.dev/diagnostics/token',
          ticketId: 'ticket'
        })
      ).rejects.toThrow('not configured')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
