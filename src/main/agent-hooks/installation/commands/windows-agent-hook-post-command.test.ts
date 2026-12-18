import { afterEach, describe, expect, it, vi } from 'vitest'
import { getManagedStatusLineScript } from '../../../claude/hooks/statusline-script'
import {
  buildWindowsAgentHookCurlPostCommand,
  buildWindowsAgentHookPostCommand
} from './windows-agent-hook-post-command'

// curl has no implicit loopback exemption, so HTTP_PROXY would otherwise carry the hook token off-box.
describe('Windows agent hook curl calls', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['form post builder', () => buildWindowsAgentHookPostCommand('gemini')],
    ['single-line builder', () => buildWindowsAgentHookCurlPostCommand('kiro')],
    [
      'claude statusline',
      () => {
        vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
        return getManagedStatusLineScript('local')
      }
    ]
  ])('%s keeps every loopback post off the proxy', (_name, build) => {
    const script = build()
    const curlCalls = script.split('curl.exe').length - 1

    expect(curlCalls).toBeGreaterThan(0)
    expect(script.split('--noproxy "127.0.0.1"').length - 1).toBe(curlCalls)
  })
})
