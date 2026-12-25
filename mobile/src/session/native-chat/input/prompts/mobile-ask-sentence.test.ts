import { describe, expect, it } from 'vitest'
import { splitAskingSentence } from './mobile-ask-sentence'

describe('splitAskingSentence', () => {
  it.each([
    ['Which format?', '', 'Which format?', ''],
    ['Tests pass. Ship it now?', 'Tests pass.', 'Ship it now?', ''],
    ['Ship it now? The branch is saved.', '', 'Ship it now?', 'The branch is saved.'],
    ['Ready? Both work.\n\nCSV or JSON? Thanks!', 'Ready? Both work.', 'CSV or JSON?', 'Thanks!'],
    ['No full stop here\n\nShip it?', 'No full stop here', 'Ship it?', ''],
    [
      '测试通过。太好了！现在发布吗？分支已保存。',
      '测试通过。太好了！',
      '现在发布吗？',
      '分支已保存。'
    ],
    ['日志写着「继续？」然后停止。要重试吗？', '日志写着「继续？」然后停止。', '要重试吗？', ''],
    ['See https://a.test/?q=1 first. Open it?', 'See https://a.test/?q=1 first.', 'Open it?', ''],
    ['It asks "really?" and stops. Go on?', 'It asks "really?" and stops.', 'Go on?', ''],
    ['Done. Use a file, e.g. CSV?', 'Done.', 'Use a file, e.g. CSV?', ''],
    ['Done. **Ship `v1.2` now?**', 'Done.', '**Ship `v1.2` now?**', '']
  ])('cuts %j around the asking sentence', (question, before, ask, after) => {
    expect(splitAskingSentence(question)).toEqual({ before, ask, after })
  })

  it.each([
    ['no question', 'Pick a format.'],
    ['a list', 'Ship it?\n\n- now\n- later'],
    ['a code block', 'Run this?\n\n```sh\nls\n```'],
    ['a cut inside bold', '**Tests pass. Ship it?**'],
    ['a cut inside a link', '[Tests pass. Ship it?](https://a.test)'],
    ['a cut inside an HTML link', '<a href="https://a.test">Tests pass. Ship it? Yes.</a>'],
    // Quadratic matching would run past the test timeout on these.
    ['a long run of periods', `${'.'.repeat(200_000)}x`],
    ['a long run of CJK stops', `${'。'.repeat(200_000)}"x`]
  ])('leaves a question with %s whole', (_name, question) => {
    expect(splitAskingSentence(question)).toBeNull()
  })
})
