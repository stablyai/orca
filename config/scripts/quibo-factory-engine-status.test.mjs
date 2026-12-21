import { describe, expect, it } from 'vitest'
import { PgReaderError } from '../../resources/plugins/launch/quibo.quibo-factory/worker/quibo-core.mjs'
import { MissingDsnError } from '../../resources/plugins/launch/quibo.quibo-factory/worker/reader.mjs'
import { mailError } from '../../resources/plugins/launch/quibo.quibo-factory/worker/inbox.mjs'
import { engineStatusPatches } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine-connection-status.mjs'

const online = { label: 'Connected', tone: 'success', tooltip: 'Connected to the engine' }

function visibleEngineItems(patches) {
  const shown = new Map()
  for (const patch of patches) {
    shown.set(patch.id, patch.visible)
  }
  return ['health', 'engine-connection'].filter((id) => shown.get(id) === true)
}

describe('quibo-factory engine status indicators', () => {
  it('shows the Engine item alone when an engine is configured', () => {
    expect(
      visibleEngineItems(engineStatusPatches({ configured: true, view: online, problem: '' }))
    ).toEqual(['engine-connection'])
  })

  it('shows the legacy health item alone when no engine is configured', () => {
    expect(visibleEngineItems(engineStatusPatches({ configured: false }))).toEqual(['health'])
  })
})

describe('quibo-factory needs-you mail source', () => {
  it('does not report a missing legacy DSN once an engine is configured', () => {
    const error = new MissingDsnError('No database configured. Set the Database env file setting.')
    expect(mailError(error, true)).toBeNull()
  })

  it('still reports the missing legacy DSN when no engine is configured', () => {
    const message = 'No database configured. Set the Database env file setting.'
    expect(mailError(new MissingDsnError(message), false)).toBe(message)
  })

  it('still reports a real database failure when an engine is configured', () => {
    expect(mailError(new PgReaderError('08006'), true)).toBe(
      'Factory database query failed (08006)'
    )
  })
})
