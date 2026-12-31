import { describe, expect, it } from 'vitest'
import { validateSlackCard } from '#shared/connector-slack-card'
import { slackActionArgs, slackReplyBody } from './connector-slack-text'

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

describe('Slack message tables', () => {
  const render = (text: string): string =>
    slackReplyBody({ conversation: { source: 'slack' }, text }).text

  it('keeps cell boundaries, code and missing values across multiple tables', () => {
    const source = [
      'Summary',
      '',
      '| Job | State | Region |',
      '| :--- | :---: | ---: |',
      '| API \\| v2 | `OK` | East |',
      '| Web | | West |',
      'Queue',
      '',
      'Key | Value',
      '--- | ---',
      'Name | Check'
    ]
    expect(render(source.join('\n'))).toBe(
      [
        'Summary',
        '',
        'Job · State · Region',
        '• API | v2 · `OK` · East',
        '• Web · — · West',
        '• Queue · — · —',
        '',
        'Key · Value',
        '• Name · Check'
      ].join('\n')
    )
  })

  it('leaves literal tables in code alone and never drops extra fields', () => {
    const table = '| A | B |\n| --- | --- |\n| x | y |'
    for (const fence of ['~~~', '```']) {
      const literal = [fence, table, fence, '', '`| A | B |`'].join('\n')
      expect(render(literal)).toBe(literal)
    }
    expect(render(`${table} overflow |`)).toBe(`${table} overflow |`)
    const literalPipe = table.replace(' x ', ' `x|z` ')
    expect(render(literalPipe)).toBe(literalPipe)
    const indented = table
      .split('\n')
      .map((line) => ` \t${line}`)
      .join('\n')
    expect(render(indented)).toBe(indented)
  })

  it('keeps a dense table whole if its expanded form would exceed the answer budget', () => {
    const table = `A|B\n-|-\n${'x|y\n'.repeat(1400)}`
    expect(render(table)).toBe(table)
  })
})
