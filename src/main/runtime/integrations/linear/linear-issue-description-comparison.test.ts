import { describe, expect, it } from 'vitest'
import { linearIssueDescriptionMarkdownKey } from './linear-issue-description-comparison'

const sameContent = (sent: string, stored: string): boolean =>
  linearIssueDescriptionMarkdownKey(sent) === linearIssueDescriptionMarkdownKey(stored)

describe('linearIssueDescriptionMarkdownKey', () => {
  it.each([
    [
      'escaped brackets',
      'Checked [measured: host · 10:00]',
      'Checked \\[measured: host · 10:00\\]'
    ],
    ['escaped tildes', 'About ~240 lines in ~9 files', 'About \\~240 lines in \\~9 files'],
    [
      'angle-bracket link target',
      'See [PR](https://e.com/pr/1).',
      'See [PR](<https://e.com/pr/1>).'
    ],
    [
      'autolinked domain',
      'Ship example.app (Home)',
      'Ship [example.app](<http://example.app>) (Home)'
    ],
    ['autolinked URL', 'Open https://e.com/a now', 'Open [https://e.com/a](<https://e.com/a>) now'],
    ['autolinked email', 'Mail a@e.com', 'Mail [a@e.com](<mailto:a@e.com>)'],
    [
      'issue key stored as a mention',
      'Blocked on ABC-12 · see notes',
      'Blocked on <issue id="1" label="ABC-12" href="[ABC-12](https://linear.app/a/issue/ABC-12)" /> · see notes'
    ],
    [
      'issue keys alone in list items',
      '- Blocked by:\n  - ABC-12\n  - ABC-13',
      '* Blocked by:\n\n  * <issue id="1" label="ABC-12" href="x" />\n  * <issue id="2" label="ABC-13" href="x" />'
    ],
    [
      'issue key alone on a line',
      'See:\n\nABC-12',
      'See:\n\n<issue id="1" label="ABC-12" href="x" />'
    ],
    ['dropped final newline', 'Next: review.\n', 'Next: review.'],
    ['decomposed accents', 'Próximo: revisão'.normalize('NFD'), 'Próximo: revisão'],
    ['CRLF', '## Notes\r\n\r\nFirst\r\nsecond\r\n', '## Notes\n\nFirst\nsecond'],
    ['bullet marker', '- first\n- second', '* first\n* second'],
    ['blank line before a list', '**Scope:**\n- one\n- two', '**Scope:**\n\n* one\n* two'],
    ['blank line before a nested list', '- **Scope:**\n  - one', '* **Scope:**\n\n  * one'],
    ['task number escape', '- [ ] 1. Share `outcome`', '- [ ] 1\\. Share `outcome`'],
    [
      'bold split around inline code',
      '**Proof (`run-1`, base `abc123`):**',
      '**Proof (**`run-1`**, base** `abc123`**):**'
    ],
    ['bold dropped from inline code', 'Build → **`OK`** (`app`)', 'Build → `OK` (`app`)']
  ])('treats %s as the same content', (_name, sent, stored) => {
    expect(sameContent(sent, stored)).toBe(true)
  })

  it.each([
    ['changed text', 'Next: review the change.', 'Next: revert the change.'],
    ['link target', '[PR](https://e.com/pr/1)', '[PR](<https://e.com/pr/2>)'],
    ['link scheme', '[e.com](http://e.com)', '[e.com](https://e.com)'],
    ['autolink scheme', '<http://e.com/a>', '<https://e.com/a>'],
    ['link title', '[PR](https://e.com "a")', '[PR](https://e.com "b")'],
    [
      'reference definition URL',
      '[PR][1]\n\n[1]: https://e.com/a',
      '[PR][1]\n\n[1]: https://e.com/b'
    ],
    ['image alt', '![before](a.png)', '![after](a.png)'],
    ['image target', '![x](a.png)', '![x](b.png)'],
    ['image alt and target split', '![b:c](a)', '![c](a:b)'],
    ['table alignment', '| a |\n| :- |\n| 1 |', '| a |\n| -: |\n| 1 |'],
    ['code block language', '```ts\nx\n```', '```js\nx\n```'],
    ['code block text', '```text\n- literal\n```', '```text\n* literal\n```'],
    ['heading level', '## Notes', '### Notes'],
    ['different issue mention', 'x ABC-12', 'x <issue id="x" label="ABC-13" href="x" />'],
    ['different block issue mention', '- ABC-12', '* <issue id="x" label="ABC-13" href="x" />'],
    [
      'two tags read as one mention',
      'ABC-12',
      '<issue id="x" href="x" />\n<issue id="y" label="ABC-12" href="y" />'
    ],
    ['relative link added', 'see docs', 'see [docs](docs)'],
    ['non-breaking space', 'a b', 'a\u00a0b'],
    ['removed bold', '**Scope:** one', 'Scope: one'],
    ['removed space between marks', '**a** b', '**a**b'],
    ['joined lines', 'line one\nline two', 'line one line two'],
    ['hard break', 'line one\\\nline two', 'line one\nline two'],
    ['inline code', 'Run `a.sh`', 'Run `b.sh`'],
    ['adjacent lists joined', '- first\n* second', '* first\n* second'],
    ['raw HTML', '<pre>\n- literal\n</pre>', '<pre>\n* literal\n</pre>'],
    ['ordered to bullet list', '1. first', '* first'],
    ['list start', '1. first', '2. first'],
    ['task state', '- [ ] done', '- [x] done']
  ])('still tells apart %s', (_name, sent, stored) => {
    expect(sameContent(sent, stored)).toBe(false)
  })
  it('matches a long spec after Linear re-serializes it', () => {
    const sent = [
      'Next: Owner · example.app (Home) · finish the smoke script (proof in `ctx_1`).',
      '',
      '**Proof already run (`ctx_1`, base `66af9b15`):**',
      '- Toolchain: Node `v22` (`~/.local/node22/bin`).',
      '- **SDK 54** (`expo ~54.0.38`):',
      '  - `xcodebuild` → **`BUILD SUCCEEDED`** (`app.app`, 70M).',
      '',
      '**Out of scope:** signing, see [PR 125](https://e.com/pr/125) and ABC-7.',
      '',
      '**Size:** ~9 files, ~380 lines. [measured: host · 10:00]',
      ''
    ].join('\n')
    const stored = [
      'Next: Owner · [example.app](<http://example.app>) (Home) · finish the smoke script (proof in `ctx_1`).',
      '',
      '**Proof already run (**`ctx_1`**, base** `66af9b15`**):**',
      '',
      '* Toolchain: Node `v22` (`~/.local/node22/bin`).',
      '* **SDK 54** (`expo ~54.0.38`):',
      '',
      '  * `xcodebuild` → `BUILD SUCCEEDED` (`app.app`, 70M).',
      '',
      '**Out of scope:** signing, see [PR 125](<https://e.com/pr/125>) and <issue id="i" label="ABC-7" href="x" />.',
      '',
      '**Size:** \\~9 files, \\~380 lines. \\[measured: host · 10:00\\]'
    ].join('\n')

    expect(sameContent(sent, stored)).toBe(true)
    expect(sameContent(sent.replace('~380', '~390'), stored)).toBe(false)
  })
})
