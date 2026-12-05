import { describe, expect, it } from 'vitest'
import { GEMINI_LAUNCH_SPEC } from './gemini-acp-launch-spec'

describe('Gemini ACP launch spec', () => {
  it('configures basic agent identity and command', () => {
    expect(GEMINI_LAUNCH_SPEC.agent).toBe('gemini')
    expect(GEMINI_LAUNCH_SPEC.command).toBe('gemini')
    expect(GEMINI_LAUNCH_SPEC.launchesWithModel).toBe(true)
    expect(GEMINI_LAUNCH_SPEC.instructionsInWorkspace).toBe(true)
  })

  it('builds ACP args without full access by passing default approval mode', () => {
    expect(GEMINI_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual([
      '--acp',
      '--approval-mode',
      'default'
    ])
  })

  it('builds ACP args with full access by passing yolo approval mode', () => {
    expect(GEMINI_LAUNCH_SPEC.args({ fullAccess: true, pluginDirs: [] })).toEqual([
      '--acp',
      '--approval-mode',
      'yolo'
    ])
  })

  it('passes selected model flag when a non-auto model is provided', () => {
    expect(
      GEMINI_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [], model: 'gemini-2.5-pro' })
    ).toEqual(['--acp', '--approval-mode', 'default', '-m', 'gemini-2.5-pro'])
  })

  it('omits model flag when model is auto or omitted', () => {
    expect(GEMINI_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [], model: 'auto' })).toEqual([
      '--acp',
      '--approval-mode',
      'default'
    ])
  })

  it('scrubs NODE_OPTIONS from environment to protect JSON-RPC stream', () => {
    const env: Record<string, string> = {
      NODE_OPTIONS: '--inspect-brk=9229',
      KEEP_ME: 'true'
    }
    const stripped = GEMINI_LAUNCH_SPEC.scrubEnvironment?.(env, {})
    expect(stripped).toEqual(['NODE_OPTIONS'])
    expect(env.NODE_OPTIONS).toBeUndefined()
    expect(env.KEEP_ME).toBe('true')
  })

  it('discovers models dynamically from command stdout', () => {
    if (GEMINI_LAUNCH_SPEC.modelDiscovery.kind === 'command') {
      const parsed = GEMINI_LAUNCH_SPEC.modelDiscovery.parse(
        'Available Gemini Models:\n\nauto (Auto)\n  Description: Default\ngemini-3.8-flash (gemini-3.8-flash)'
      )
      expect(parsed).toEqual([
        { id: 'auto', label: 'Auto', isDefault: true, efforts: [] },
        { id: 'gemini-3.8-flash', label: 'gemini-3.8-flash', isDefault: false, efforts: [] }
      ])
    }
  })
})
