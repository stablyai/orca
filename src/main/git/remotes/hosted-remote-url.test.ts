import { describe, expect, it } from 'vitest'
import { buildHostedRemoteFileUrl, parseHostedRemote } from './hosted-remote-url'

describe('buildHostedRemoteFileUrl line links', () => {
  // GitHub renders Markdown and ignores the line anchor unless the plain view is asked for.
  it('asks GitHub for the plain view of a Markdown file so the line anchor works', () => {
    expect(
      buildHostedRemoteFileUrl(
        parseHostedRemote('git@github.com:acme/app.git'),
        'docs/README.md',
        'main',
        14
      )
    ).toBe('https://github.com/acme/app/blob/main/docs/README.md?plain=1#L14')
    expect(
      buildHostedRemoteFileUrl(
        parseHostedRemote('https://github.com/acme/app.git'),
        'CHANGELOG.MD',
        'main',
        3,
        9
      )
    ).toBe('https://github.com/acme/app/blob/main/CHANGELOG.MD?plain=1#L3-L9')
  })

  // GitHub renders Livebook notebooks and ronn man pages as Markdown too.
  it.each(['notebook.livemd', 'man/tool.1.ronn'])('asks for the plain view of %s', (file) => {
    expect(
      buildHostedRemoteFileUrl(parseHostedRemote('git@github.com:acme/app.git'), file, 'main', 2)
    ).toBe(`https://github.com/acme/app/blob/main/${file}?plain=1#L2`)
  })

  it('leaves code files and other hosts as they were', () => {
    expect(
      buildHostedRemoteFileUrl(
        parseHostedRemote('git@github.com:acme/app.git'),
        'src/a.ts',
        'main',
        5
      )
    ).toBe('https://github.com/acme/app/blob/main/src/a.ts#L5')
    expect(
      buildHostedRemoteFileUrl(
        parseHostedRemote('git@gitlab.com:acme/app.git'),
        'README.md',
        'main',
        14
      )
    ).toBe('https://gitlab.com/acme/app/-/blob/main/README.md#L14')
  })
})
