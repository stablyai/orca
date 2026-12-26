import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAgentExecutableIdentityProbe } from '../../shared/agent-launch/catalog/agent-executable-identity'
import { runPreflightScriptInWsl } from './preflight-wsl-command'
import {
  _resetWslAgentExecutableIdentityCache,
  buildWslIdentityProbeScript,
  invalidateWslAgentExecutableIdentityCache,
  probeWslAgentExecutableIdentity
} from './wsl-agent-executable-identity'

vi.mock('./preflight-wsl-command', () => ({
  runPreflightScriptInWsl: vi.fn()
}))

type WslProcessResult = Awaited<ReturnType<typeof runPreflightScriptInWsl>>

const STEP_CODE_HELP =
  'step - AI coding assistant with read, bash, edit, write tools\n  ~/.stepcode/config.toml\n'
const SMALLSTEP_HELP = 'NAME\n  step -- plumbing for distributed systems\n'

function wslResult(stdout: string, overrides: Partial<WslProcessResult> = {}): WslProcessResult {
  return {
    environmentResolved: true,
    code: 0,
    stdout,
    stderr: '',
    timedOut: false,
    outputTruncated: false,
    ...overrides
  }
}

afterEach(() => {
  _resetWslAgentExecutableIdentityCache()
  vi.mocked(runPreflightScriptInWsl).mockReset()
})

describe('WSL Step Code executable identity probe', () => {
  it('exports override PATH before resolving the command in the guest', () => {
    const script = buildWslIdentityProbeScript('step', ['--help'], {
      PATH: '/opt/step/bin:/usr/bin'
    })
    const exportIndex = script.indexOf("export PATH='/opt/step/bin:/usr/bin'")
    const lookupIndex = script.indexOf("_orca_lookup_command='step'")
    expect(exportIndex).toBeGreaterThan(-1)
    expect(lookupIndex).toBeGreaterThan(exportIndex)
  })

  it('only expands tilde paths that the launch shell would expand', () => {
    const expanded = buildWslIdentityProbeScript('~/bin/step', ['--', '~/step.mjs'], undefined, {
      command: true,
      args: [false, true]
    })
    expect(expanded).toContain('_orca_probe_cmd="$HOME/"\'bin/step\'')
    expect(expanded).toContain('exec "$resolved" \'--\' "$HOME/"\'step.mjs\'')

    const literal = buildWslIdentityProbeScript('~/bin/step', ['--', '~/step.mjs'], undefined, {
      command: false,
      args: [false, false]
    })
    expect(literal).not.toContain('_orca_probe_cmd')
    expect(literal).not.toContain('"$HOME/"')
  })

  it('does not join or cache stale in-flight verdicts after refresh invalidation', async () => {
    const probe = getAgentExecutableIdentityProbe('step')
    if (!probe) {
      throw new Error('Expected Step Code identity probe')
    }
    const first = Promise.withResolvers<WslProcessResult>()
    vi.mocked(runPreflightScriptInWsl)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(wslResult(STEP_CODE_HELP))

    const staleProbe = probeWslAgentExecutableIdentity(
      'step',
      probe,
      { distro: 'Ubuntu' },
      'step',
      probe.args,
      ''
    )

    // User installs Step Code and clicks refresh while the first Smallstep probe is still running.
    invalidateWslAgentExecutableIdentityCache('Ubuntu')
    await expect(
      probeWslAgentExecutableIdentity('step', probe, { distro: 'Ubuntu' }, 'step', probe.args, '')
    ).resolves.toBe(true)

    // The superseded Smallstep probe finishes later and must not overwrite the verified verdict.
    first.resolve(wslResult(SMALLSTEP_HELP))
    await expect(staleProbe).resolves.toBe(false)
    await expect(
      probeWslAgentExecutableIdentity('step', probe, { distro: 'Ubuntu' }, 'step', probe.args, '')
    ).resolves.toBe(true)
    expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(2)
  })

  it('does not negatively cache unresolved WSL environment failures and recovers immediately', async () => {
    const probe = getAgentExecutableIdentityProbe('step')
    if (!probe) {
      throw new Error('Expected Step Code identity probe')
    }
    vi.mocked(runPreflightScriptInWsl)
      .mockResolvedValueOnce(wslResult('', { environmentResolved: false, code: 127 }))
      .mockResolvedValueOnce(wslResult(STEP_CODE_HELP, { environmentResolved: true, code: 0 }))

    await expect(
      probeWslAgentExecutableIdentity('step', probe, { distro: 'Ubuntu' }, 'step', probe.args, '')
    ).resolves.toBe(false)

    // Once the WSL environment recovers, the very next probe re-runs and detects Step Code immediately.
    await expect(
      probeWslAgentExecutableIdentity('step', probe, { distro: 'Ubuntu' }, 'step', probe.args, '')
    ).resolves.toBe(true)
    expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(2)
  })

  it('caches definitive failures when environmentResolved is true and caches positive proofs even when unresolved', async () => {
    const probe = getAgentExecutableIdentityProbe('step')
    if (!probe) {
      throw new Error('Expected Step Code identity probe')
    }
    vi.mocked(runPreflightScriptInWsl).mockResolvedValueOnce(
      wslResult(SMALLSTEP_HELP, { environmentResolved: true, code: 0 })
    )

    await expect(
      probeWslAgentExecutableIdentity('step', probe, { distro: 'Ubuntu' }, 'step', probe.args, '')
    ).resolves.toBe(false)
    await expect(
      probeWslAgentExecutableIdentity('step', probe, { distro: 'Ubuntu' }, 'step', probe.args, '')
    ).resolves.toBe(false)
    expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(1)

    // Positive proof with environmentResolved: false is still cacheable.
    vi.mocked(runPreflightScriptInWsl).mockResolvedValueOnce(
      wslResult(STEP_CODE_HELP, { environmentResolved: false, code: 0 })
    )
    await expect(
      probeWslAgentExecutableIdentity('step', probe, { distro: 'Debian' }, 'step', probe.args, '')
    ).resolves.toBe(true)
    await expect(
      probeWslAgentExecutableIdentity('step', probe, { distro: 'Debian' }, 'step', probe.args, '')
    ).resolves.toBe(true)
    expect(vi.mocked(runPreflightScriptInWsl)).toHaveBeenCalledTimes(2)
  })
})
