import { expect, it, vi } from 'vitest'
import * as npmDiagnostic from './agent-cli-npm-failure'
import { manualUpdateResult } from './agent-cli-updater-output'

function unchangedAntigravityUpdateResult() {
  return manualUpdateResult(
    'antigravity',
    {
      program: '/bin/agy',
      realPath: '/bin/agy',
      command: 'agy',
      env: {},
      version: { prefixArgs: [], env: {} }
    },
    '1.5.32',
    '1.5.32',
    null,
    {
      code: 0,
      signal: null,
      stdout: '',
      stderr: '',
      output: '',
      timedOut: false,
      stoppedBecause: null
    },
    'agy update',
    {}
  )
}

it('rejects an unchanged Antigravity version when its release manifest is unavailable', async () => {
  const result = await unchangedAntigravityUpdateResult()
  expect(result.ok).toBe(false)
})

it('sanitizes supplemental Antigravity update diagnostics', async () => {
  const sample = 'syntheticCredentialMarker42'
  const supplementary = vi
    .spyOn(npmDiagnostic, 'npmFailureReason')
    .mockResolvedValue(`npm error request failed\nAUTH_TOKEN=${sample}`)
  try {
    const result = await unchangedAntigravityUpdateResult()

    expect(result).toMatchObject({
      ok: false,
      output: expect.stringContaining('npm error request failed')
    })
    if (!result.ok) {
      expect(result.output).not.toContain(sample)
    }
  } finally {
    supplementary.mockRestore()
  }
})
