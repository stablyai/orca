import { expect, it } from 'vitest'
import { checkAgentCliVersion } from '../agent-launch/preflight/agent-cli-version-probe'
import { OPENCODE_MINIMUM_VERSIONS } from '../acp/launch/acp-minimum-versions'
import { CURSOR_LAUNCH_SPEC } from './cursor-acp-launch-spec'

it('keeps dated Cursor builds below the ACP floor out of the unified release family', async () => {
  const probe = (version: string, minimumVersions = CURSOR_LAUNCH_SPEC.minimumVersions ?? []) =>
    checkAgentCliVersion(
      {
        program: process.execPath,
        prefixArgs: ['-e', `console.log(${JSON.stringify(`Cursor Agent ${version}`)})`, '--']
      },
      minimumVersions
    )

  expect(await probe('2025.12.31-abc123')).toEqual({
    status: 'tooOld',
    version: '2025.12.31-abc123',
    minimumVersion: '2026.10.21'
  })
  expect(await probe('2026.10.20-abc123')).toMatchObject({ status: 'tooOld' })
  expect(await probe('2.0.12')).toMatchObject({ status: 'tooOld' })
  expect(await probe('2.0.13')).toEqual({ status: 'ready', version: '2.0.13' })
  expect(await probe('2026.10.22-27dcf5f')).toEqual({
    status: 'ready',
    version: '2026.10.22-27dcf5f'
  })

  // Agents with ascending numeric release lines retain their existing per-major floors.
  for (const [version, status] of [
    ['1.18.30', 'tooOld'],
    ['1.18.31', 'ready'],
    ['2.0.13', 'tooOld'],
    ['2.0.14', 'ready'],
    ['3.0.0', 'ready']
  ]) {
    expect(await probe(version, OPENCODE_MINIMUM_VERSIONS)).toMatchObject({ status })
  }
})
