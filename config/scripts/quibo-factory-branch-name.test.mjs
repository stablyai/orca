import { describe, expect, it } from 'vitest'
import { branchName } from '../../resources/plugins/launch/quibo.quibo-factory/worker/detail.mjs'

describe('quibo-factory run branch', () => {
  it('reads the runner branch from the ticket body, stripping refs/heads', () => {
    expect(branchName({ branch: 'refs/heads/quibo/ticket-349-9b1c2d3e' }, [])).toBe(
      'quibo/ticket-349-9b1c2d3e'
    )
  })

  it('falls back to the newest event that names a runner branch', () => {
    const events = [{ body: { note: 'x' } }, { body: { branch: 'quibo/ticket-349-9b1c2d3e' } }]
    expect(branchName({}, events)).toBe('quibo/ticket-349-9b1c2d3e')
  })

  it('shows nothing for a branch outside the runner naming', () => {
    expect(branchName({ branch: 'main; rm -rf ~' }, [{ body: { branch: 'feature/x' } }])).toBe('')
    expect(branchName({}, [])).toBe('')
  })
})
