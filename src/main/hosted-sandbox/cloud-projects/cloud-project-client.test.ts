import { describe, expect, it } from 'vitest'
import { variablePath } from './cloud-project-client'

const ID = 'env_0123456789abcdef'

describe('variablePath', () => {
  it('writes the project scope when no target is given, as before scopes reached the desktop', () => {
    expect(variablePath(ID, 'API_KEY')).toBe(
      `v1/cloud-projects/${ID}/variables/API_KEY?scope=project`
    )
  })

  it('names the personal scope', () => {
    expect(variablePath(ID, 'API_KEY', { scope: 'personal' })).toBe(
      `v1/cloud-projects/${ID}/variables/API_KEY?scope=personal`
    )
  })

  it('names one workspace for the thread scope', () => {
    const sandboxId = `sbx_${'a'.repeat(24)}`
    expect(variablePath(ID, 'API_KEY', { scope: 'thread', sandboxId })).toBe(
      `v1/cloud-projects/${ID}/variables/API_KEY?scope=thread&sandbox=${sandboxId}`
    )
  })

  it('refuses a thread write without a well-formed workspace id', () => {
    expect(() => variablePath(ID, 'API_KEY', { scope: 'thread' })).toThrow()
    expect(() =>
      variablePath(ID, 'API_KEY', { scope: 'thread', sandboxId: 'sbx_1&scope=project' })
    ).toThrow()
  })

  it('refuses a bad name before it reaches a URL', () => {
    expect(() => variablePath(ID, 'api key')).toThrow()
  })
})
