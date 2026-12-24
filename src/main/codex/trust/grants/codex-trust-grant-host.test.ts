import { describe, expect, it, vi } from 'vitest'

vi.mock('@orca/process-host', () => ({
  runProcess: async () => ({ code: 1, timedOut: false, stdout: '', stderr: '' })
}))

import { resolveCodexTrustGrantHost } from './codex-trust-grant-host'

describe('resolveCodexTrustGrantHost', () => {
  it('disables plugins in the WSL app-server grant invocation', async () => {
    const resolved = await resolveCodexTrustGrantHost({
      kind: 'wsl',
      distro: 'Ubuntu',
      linuxRuntimeHome: '/home/me/.codex'
    })
    const request = resolved.buildRequest({
      runtimeHomePath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\.codex',
      managedCommand: 'orca-hook',
      expectedTrustKeys: []
    })

    const shellScript = request.invocation.args.at(-1) ?? ''
    expect(shellScript).toContain(
      "exec \"$resolved\" '\\''-c'\\'' '\\''approval_policy=on-request'\\'' '\\''-c'\\'' '\\''features.plugins=false'\\'' '\\''app-server'\\''"
    )
  })
})
