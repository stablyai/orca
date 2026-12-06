import { describe, expect, it } from 'vitest'
import { buildSaveIssueRequest } from './linear-save-issue-request'

function buildWithEstimate(estimate: string) {
  return buildSaveIssueRequest(
    new Map([
      ['id', 'ENG-1'],
      ['estimate', estimate]
    ]),
    '/repo',
    false
  )
}

describe('buildSaveIssueRequest --estimate', () => {
  it.each(['2.5', '-2'])('rejects %s like linear create and estimate set do', async (value) => {
    await expect(buildWithEstimate(value)).rejects.toThrow(
      '--estimate must be a non-negative integer'
    )
  })

  it('keeps null as a clear and passes whole estimates through', async () => {
    await expect(buildWithEstimate('null')).resolves.toMatchObject({ estimate: null })
    await expect(buildWithEstimate('3')).resolves.toMatchObject({ estimate: 3 })
  })
})
