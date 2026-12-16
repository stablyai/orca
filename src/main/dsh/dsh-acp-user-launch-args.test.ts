import { describe, expect, it } from 'vitest'
import { readAgentSessionArgumentProblem } from '../../shared/agent-session/failures/agent-session-argument-problem'
import { StructuredAgentArgumentsError } from '../native-chat/agent-launch/structured-agent-arguments-error'
import {
  dshUserHome,
  parseDshUserLaunchArgs,
  readDshLaunchArgsSelection,
  resolveDshUserLaunchArgs
} from './dsh-acp-user-launch-args'

describe('DSH ACP user launch arguments', () => {
  it('forwards --profile and repeatable --patch across =/space forms while expanding paths and dropping non-ACP flags', () => {
    expect(
      resolveDshUserLaunchArgs(
        [
          '--resume',
          'sess-123',
          '--from-default-profile',
          'web',
          '--profile',
          'custom-acp',
          '--patch=~/providers.yml',
          '--patch',
          './local-overlay.yml',
          '--dump-config',
          '--unknown',
          '--',
          '--profile',
          'ignored-after-terminator'
        ],
        { HOME: '/Users/floatshell' },
        '/Users/floatshell/work/repo',
        'darwin'
      )
    ).toEqual([
      '--profile',
      'custom-acp',
      '--patch',
      '/Users/floatshell/providers.yml',
      '--patch',
      '/Users/floatshell/work/repo/local-overlay.yml'
    ])

    expect(
      resolveDshUserLaunchArgs(
        ['--profile=web', '--patch', '~\\extra.yml', '--patch', '.\\overlay.yml'],
        { USERPROFILE: 'C:\\Users\\floatshell' },
        'C:\\repo',
        'win32'
      )
    ).toEqual([
      '--profile',
      'web',
      '--patch',
      'C:\\Users\\floatshell\\extra.yml',
      '--patch',
      'C:\\repo\\overlay.yml'
    ])

    expect(dshUserHome({ USERPROFILE: 'C:\\Users\\alice', HOME: '/ignored' }, 'win32')).toBe(
      'C:\\Users\\alice'
    )
    expect(readDshLaunchArgsSelection(['--patch', '/a.yml'])).toEqual({
      profile: 'acp',
      hasExplicitProfile: false,
      patches: ['/a.yml']
    })
    expect(readDshLaunchArgsSelection(['--profile', 'web', '--patch', '/a.yml'])).toEqual({
      profile: 'web',
      hasExplicitProfile: true,
      patches: ['/a.yml']
    })

    // Preserves quoted trailing/leading whitespace in patch filenames across resolution and parsing.
    const spaced = resolveDshUserLaunchArgs(
      ['--patch', '/tmp/overlay.yml ', '--patch= lead.yml'],
      { HOME: '/Users/floatshell' },
      undefined,
      'darwin'
    )
    expect(spaced).toEqual([
      '--patch',
      '/tmp/overlay.yml ',
      '--patch',
      '/Users/floatshell/ lead.yml'
    ])
    expect(readDshLaunchArgsSelection(spaced)).toEqual({
      profile: 'acp',
      hasExplicitProfile: false,
      patches: ['/tmp/overlay.yml ', '/Users/floatshell/ lead.yml']
    })
  })

  it('rejects duplicate --profile, desktop/traversal profiles, and missing flag values with round-trippable argument problems', () => {
    const cases: readonly {
      tokens: readonly string[]
      option: string
      problem: 'unsupportedOption' | 'missingValue' | 'multipleValues'
    }[] = [
      {
        tokens: ['--profile', 'a', '--profile', 'b'],
        option: '--profile',
        problem: 'multipleValues'
      },
      { tokens: ['--profile=a', '--profile=b'], option: '--profile', problem: 'multipleValues' },
      { tokens: ['--profile', 'desktop'], option: '--profile', problem: 'unsupportedOption' },
      { tokens: ['--profile=DESKTOP'], option: '--profile', problem: 'unsupportedOption' },
      { tokens: ['--profile', '../escape'], option: '--profile', problem: 'unsupportedOption' },
      { tokens: ['--profile', 'a/b'], option: '--profile', problem: 'unsupportedOption' },
      { tokens: ['--profile', 'a\\b'], option: '--profile', problem: 'unsupportedOption' },
      { tokens: ['--profile'], option: '--profile', problem: 'missingValue' },
      { tokens: ['--profile='], option: '--profile', problem: 'missingValue' },
      { tokens: ['--profile', '--patch', '/a.yml'], option: '--profile', problem: 'missingValue' },
      { tokens: ['--patch'], option: '--patch', problem: 'missingValue' },
      { tokens: ['--patch=   '], option: '--patch', problem: 'missingValue' },
      { tokens: ['--patch', '--profile', 'web'], option: '--patch', problem: 'missingValue' }
    ]

    for (const testCase of cases) {
      let caught: unknown
      try {
        parseDshUserLaunchArgs(testCase.tokens, { homePath: '/home/u', platform: 'linux' })
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(StructuredAgentArgumentsError)
      if (!(caught instanceof StructuredAgentArgumentsError)) {
        throw new Error('Expected StructuredAgentArgumentsError')
      }
      const problem = caught.argumentProblem
      expect(problem).toEqual({
        agent: 'DeepSeek Harness',
        option: testCase.option,
        problem: testCase.problem
      })
      expect(readAgentSessionArgumentProblem(problem)).toEqual(problem)
    }
  })
})
