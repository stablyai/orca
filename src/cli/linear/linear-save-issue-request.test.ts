import { describe, expect, it } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import { COMMAND_SPECS } from '../specs/index'
import { buildSaveIssueRequest } from './linear-save-issue-request'

function build(extraFlags: [string, string][]) {
  return buildSaveIssueRequest(new Map([['id', 'ENG-1'], ...extraFlags]), '/repo', false)
}

function buildWithEstimate(estimate: string) {
  return build([['estimate', estimate]])
}

describe('buildSaveIssueRequest --estimate', () => {
  it.each(['2.5', '-2', '  '])(
    'rejects %j like linear create and estimate set do',
    async (value) => {
      await expect(buildWithEstimate(value)).rejects.toThrow(
        '--estimate must be a non-negative integer'
      )
    }
  )

  it('keeps null as a clear and passes whole estimates through', async () => {
    await expect(buildWithEstimate('null')).resolves.toMatchObject({ estimate: null })
    await expect(buildWithEstimate('3')).resolves.toMatchObject({ estimate: 3 })
  })
})

describe('buildSaveIssueRequest --id', () => {
  it('rejects an empty issue id beside --current instead of updating the current issue', async () => {
    await expect(
      buildSaveIssueRequest(
        new Map<string, string | boolean>([
          ['id', ''],
          ['current', true]
        ]),
        '/repo',
        false
      )
    ).rejects.toThrow('Missing value for --id')
  })

  it.each([[['linear', 'save-issue', '']], [['linear', 'save-issue', '--id', '']]])(
    'rejects an empty id parsed from %j',
    async (argv) => {
      const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
      const parsed = normalizeCommandPositionals(
        COMMAND_SPECS,
        parseArgs(argv, paths, COMMAND_SPECS)
      )

      await expect(buildSaveIssueRequest(parsed.flags, '/repo', false)).rejects.toThrow(
        'Missing value for --id'
      )
    }
  )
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

describe('buildSaveIssueRequest blank nullable flags', () => {
  it.each(['parent-id', 'project', 'assignee'])(
    'rejects an empty --%s instead of reading it as omitted',
    async (flag) => {
      await expect(build([[flag, '']])).rejects.toThrow(`Missing value for --${flag}`)
    }
  )
})
