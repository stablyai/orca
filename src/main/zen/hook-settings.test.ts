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

  it('sends the events whose order matters on the calling thread', () => {
    const source = buildZenExtensionSource(SCRIPT)

    // A start must precede the cache-clearing it does, and a stop must not race process exit.
    expect(source).toContain('if event in ("SessionStart", "Stop"):')
    expect(source).toContain('threading.Thread(target=_post')
  })
})
