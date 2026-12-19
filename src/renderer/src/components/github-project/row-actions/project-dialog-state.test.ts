import { describe, expect, it } from 'vitest'
import { projectDialogRepoLabel } from './project-dialog-state'

describe('projectDialogRepoLabel', () => {
  const origin = { owner: 'acme', repo: 'api' }

  it('names the repo when Tasks lists more than one repo', () => {
    expect(projectDialogRepoLabel(origin, new Set(['web', 'api']))).toBe('acme/api')
  })

  it('names no repo when Tasks lists one repo', () => {
    expect(projectDialogRepoLabel(origin, new Set(['api']))).toBeNull()
  })
})
