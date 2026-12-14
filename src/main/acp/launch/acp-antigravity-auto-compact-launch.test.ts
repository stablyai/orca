import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { antigravityHostAccountHome } from '../../antigravity/antigravity-host-acp'
import { resolveAcpLaunchInvocation } from './acp-structured-launch-resolution'

const folders: string[] = []
afterEach(() => {
  folders.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }))
})

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), 'agy-autocompact-'))
  folders.push(path)
  return path
}

describe('Antigravity ACP launch auto-compact override env', () => {
  it('passes configured antigravityAutoCompactOverride as AGY_CLI_AUTO_COMPACT_OVERRIDE', async () => {
    const home = folder()
    const invocation = await resolveAcpLaunchInvocation(
      ANTIGRAVITY_LAUNCH_SPEC,
      antigravityHostAccountHome(home),
      {
        resolveEnvironment: async () => ({
          PATH: '/usr/bin',
          HOME: home,
          AGY_CLI_AUTO_COMPACT_OVERRIDE: '300K'
        }),
        resolveCommandSettings: () => ({
          antigravityAutoCompactOverride: '500k'
        }),
        resolveCommand: () => '/opt/agy/bin/agy',
        inheritedEnv: {},
        dataDirectory: folder()
      }
    )
    expect(invocation.env.AGY_CLI_AUTO_COMPACT_OVERRIDE).toBe('500K')
  })

  it('preserves AGY_CLI_AUTO_COMPACT_OVERRIDE from the launch environment when the setting is unset', async () => {
    const home = folder()
    const invocation = await resolveAcpLaunchInvocation(
      ANTIGRAVITY_LAUNCH_SPEC,
      antigravityHostAccountHome(home),
      {
        resolveEnvironment: async () => ({
          PATH: '/usr/bin',
          HOME: home,
          AGY_CLI_AUTO_COMPACT_OVERRIDE: '400K'
        }),
        resolveCommandSettings: () => ({
          antigravityAutoCompactOverride: null
        }),
        resolveCommand: () => '/opt/agy/bin/agy',
        inheritedEnv: {},
        dataDirectory: folder()
      }
    )
    expect(invocation.env.AGY_CLI_AUTO_COMPACT_OVERRIDE).toBe('400K')
  })
})
