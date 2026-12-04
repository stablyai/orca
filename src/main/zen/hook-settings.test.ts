import { describe, expect, it } from 'vitest'
import {
  buildZenExtensionSource,
  isZenManagedExtension,
  ZEN_MANAGED_EXTENSION_MARKER
} from './hook-settings'

const SCRIPT = '/Users/dev/.orca/agent-hooks/zen-hook.sh'

describe('buildZenExtensionSource', () => {
  it('starts with the marker that guards removal', () => {
    const source = buildZenExtensionSource(SCRIPT)

    expect(source.startsWith(ZEN_MANAGED_EXTENSION_MARKER)).toBe(true)
    expect(isZenManagedExtension(source)).toBe(true)
    expect(isZenManagedExtension('def register(api): pass\n')).toBe(false)
  })

  it('points the bridge at the managed script and subscribes to every event', () => {
    const source = buildZenExtensionSource(SCRIPT)

    expect(source).toContain(`SCRIPT = ${JSON.stringify(SCRIPT)}`)
    for (const event of [
      'message_start',
      'tool_execution_start',
      'tool_execution_end',
      'agent_end'
    ]) {
      expect(source).toContain(`api.on("${event}"`)
    }
  })

  it('posts every event on the calling thread so a tool result cannot overtake its Stop', () => {
    const source = buildZenExtensionSource(SCRIPT)

    // A background post can land after the Stop that ended its turn, leaving the row on "working".
    expect(source).not.toContain('threading.Thread')
    expect(source).toContain('    _post(payload)')
  })

  it('forwards a failed tool result as the failure text', () => {
    const source = buildZenExtensionSource(SCRIPT)

    expect(source).toContain('def _result_text(event):')
    expect(source).toContain('fields["error"] = _result_text(event)')
  })
})
