import { describe, expect, it } from 'vitest'
import { validateSlackCard } from '#shared/connectors/connector-slack-card'
import { slackActionArgs } from './connector-slack-text'

describe('slackActionArgs', () => {
  it('redacts local paths in a reply card, including WSL UNC paths in chart labels while keeping them unique and valid', () => {
    const card = {
      title:
        'Paths \\\\wsl$\\Ubuntu\\home\\Alice (Work)\\private\\report.txt,https://cdn.orca.dev/docs and https://cdn.orca.dev//wsl$/Ubuntu/home/a/x',
      blocks: [
        {
          type: 'chart' as const,
          title: 'Files',
          chart: {
            kind: 'bar' as const,
            categories: ['/Users/a/log', '/Users/b/log'],
            series: [{ name: '//wsl$/U/home/a/x', values: [1, 2] }]
          }
        },
        {
          type: 'chart' as const,
          title: 'Pie',
          chart: {
            kind: 'pie' as const,
            segments: [
              { label: '/Users/a/x', value: 1 },
              { label: '/Users/b/x', value: 2 }
            ]
          }
        }
      ]
    }
    const redacted = slackActionArgs({ card }).card
    expect(redacted).toBeDefined()
    expect(validateSlackCard(redacted).ok).toBe(true)
    expect(redacted?.title).toBe(
      'Paths report.txt,https://cdn.orca.dev/docs and https://cdn.orca.dev//wsl$/Ubuntu/home/a/x'
    )
    expect(JSON.stringify(redacted)).not.toContain('/Users/')
    expect(JSON.stringify(redacted)).not.toContain('Alice (Work)')
  })
})
