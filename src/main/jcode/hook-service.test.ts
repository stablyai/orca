import { describe, expect, it } from 'vitest'
import { buildJcodeHookScript } from './hook-service'

describe('jcode hook script', () => {
  it('drops events for transient sessions without a snapshot', () => {
    const script = buildJcodeHookScript('posix')

    expect(script).toContain('jcode_home="${JCODE_HOME:-$HOME/.jcode}"')
    expect(script).toContain(
      'if [ -n "$JCODE_HOOK_SESSION_ID" ] && [ ! -f "$jcode_home/sessions/$JCODE_HOOK_SESSION_ID.json" ]; then'
    )
    expect(script).toContain('  exit 0')
  })

  it('drains pre_tool input before refusing a transient session', () => {
    const script = buildJcodeHookScript('posix')
    const drain = script.indexOf('"$JCODE_HOOK_EVENT" = pre_tool')
    const guard = script.indexOf('sessions/$JCODE_HOOK_SESSION_ID.json')

    expect(drain).toBeGreaterThan(-1)
    expect(guard).toBeGreaterThan(drain)
  })

  it('guards the Windows script by the snapshot path too', () => {
    const script = buildJcodeHookScript('local')

    if (!script.includes('@echo off')) {
      return
    }
    expect(script).toContain(
      'if defined JCODE_HOOK_SESSION_ID if not exist "%ORCA_JCODE_HOME%\\sessions\\%JCODE_HOOK_SESSION_ID%.json" exit /b 0'
    )
  })
})
