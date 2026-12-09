import { describe, expect, it } from 'vitest'
import {
  NATIVE_CHAT_AGENTS,
  agentChatPermissionModes,
  pendingSwitchPermission,
  queuedPickPermissionMode
} from './agent-chat-permission-support'

const CURRENT_MODES = [undefined, 'ask', 'accept-edits', 'auto', 'full-access', 'own'] as const

const AGENTS_WITH_MODES = NATIVE_CHAT_AGENTS.filter(
  (agent) => agentChatPermissionModes(agent) !== null
)

describe('pendingSwitchPermission', () => {
  it('enforces the destination ceiling and never silently carries full-access across any agent pair', () => {
    expect(AGENTS_WITH_MODES.length).toBeGreaterThan(1)

    for (const _from of AGENTS_WITH_MODES) {
      for (const to of AGENTS_WITH_MODES) {
        for (const current of CURRENT_MODES) {
          const resolved = pendingSwitchPermission(to, undefined, current)
          expect(resolved).not.toBeNull()
          if (!resolved) {
            continue
          }

          // With no explicit pick, destination mode is never full-access.
          expect(resolved.mode).not.toBe('full-access')

          // Every offered mode is accepted unchanged by the host's queuedPickPermissionMode.
          expect(resolved.modes.length).toBeGreaterThan(0)
          for (const offered of resolved.modes) {
            expect(queuedPickPermissionMode(to, offered, current)).toBe(offered)
          }

          // From full-access, an explicit full-access opt-in is offered and kept.
          if (current === 'full-access') {
            expect(resolved.modes).toContain('full-access')
            const optedIn = pendingSwitchPermission(to, 'full-access', current)
            expect(optedIn?.mode).toBe('full-access')
            expect(queuedPickPermissionMode(to, 'full-access', current)).toBe('full-access')
          }

          // From ask, full-access is never offered or accepted.
          if (current === 'ask') {
            expect(resolved.modes).not.toContain('full-access')
            const rejected = pendingSwitchPermission(to, 'full-access', current)
            expect(rejected?.mode).toBe('ask')
            expect(queuedPickPermissionMode(to, 'full-access', current)).toBe('ask')
          }
        }
      }
    }
  })

  it('returns null for agents without approval modes', () => {
    expect(pendingSwitchPermission('pi', undefined, 'full-access')).toBeNull()
    expect(pendingSwitchPermission('aug', 'full-access', 'full-access')).toBeNull()
  })
})
