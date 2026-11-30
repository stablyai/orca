import { describe, expect, it } from 'vitest'

import { acpConfirmIdle } from './acp-confirm-idle'
import type { AcpStructuredChildren } from './children/acp-structured-child-lifecycle'
import type { AcpStructuredChild } from './children/acp-structured-child'

// Test stub: only the fields acpConfirmIdle reads (connection.exited, spec.agent, turns, lane).
function sessionWith(overrides: {
  exited?: boolean
  agent?: string
  running?: boolean
  backgrounded?: string[]
}): AcpStructuredChild {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub of the adapter's session shape; acpConfirmIdle only reads these fields
  return {
    connection: { exited: overrides.exited ?? false },
    spec: { agent: overrides.agent ?? 'kimi' },
    lane: { translator: { backgroundTasks: { runningIds: overrides.backgrounded ?? [] } } },
    turns: { running: overrides.running ?? false }
  } as unknown as AcpStructuredChild
}

function childrenWith(session?: AcpStructuredChild): AcpStructuredChildren {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub exposing only the sessions map acpConfirmIdle uses
  const children = { sessions: new Map<string, AcpStructuredChild>() } as AcpStructuredChildren
  if (session) {
    children.sessions.set('s1', session)
  }
  return children
}

describe('acpConfirmIdle', () => {
  it('answers busy for a live running turn', async () => {
    await expect(acpConfirmIdle(childrenWith(sessionWith({ running: true })), 's1')).resolves.toBe(
      'busy'
    )
  })

  it('answers busy for an in-flight backgrounded task after its turn ended', async () => {
    await expect(
      acpConfirmIdle(childrenWith(sessionWith({ backgrounded: ['call-1'] })), 's1')
    ).resolves.toBe('busy')
  })

  it('stays silent once the backgrounded task settles', () => {
    expect(acpConfirmIdle(childrenWith(sessionWith({})), 's1')).toBeUndefined()
  })

  it('stays silent on an exited connection', () => {
    expect(
      acpConfirmIdle(childrenWith(sessionWith({ exited: true, running: true })), 's1')
    ).toBeUndefined()
  })

  it('keeps the OMP unknown fallback', async () => {
    await expect(acpConfirmIdle(childrenWith(sessionWith({ agent: 'omp' })), 's1')).resolves.toBe(
      'unknown'
    )
  })

  it('stays silent for a missing session', () => {
    expect(acpConfirmIdle(childrenWith(), 's1')).toBeUndefined()
  })
})
