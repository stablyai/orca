import { describe, expect, it } from 'vitest'
import { buildSaveIssueRequest } from './linear-save-issue-request'

function build(extraFlags: [string, string][]) {
  return buildSaveIssueRequest(new Map([['id', 'ENG-1'], ...extraFlags]), '/repo', false)
}

function buildWithEstimate(estimate: string) {
  return build([['estimate', estimate]])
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

describe('buildSaveIssueRequest --description', () => {
  it('preserves an explicitly empty --description so updates can clear it', async () => {
    await expect(build([['description', '']])).resolves.toMatchObject({ description: '' })
  })

  it('rejects combining an empty --description with --body', async () => {
    await expect(
      build([
        ['description', ''],
        ['body', 'replacement text']
      ])
    ).rejects.toThrow('Use either --description or --body, not both')
  })
})
