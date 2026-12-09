import { describe, expect, it } from 'vitest'
import {
  desktopEntryLaunchArgs,
  parseDesktopEntry,
  splitDesktopEntryExec
} from './linux-installed-browsers'

const URL = 'https://example.com/a?b=1&c=%20d'

function launchArgsFor(exec: string): string[] | null {
  const args = splitDesktopEntryExec(exec)
  return args ? desktopEntryLaunchArgs(args, URL) : null
}

describe('Desktop Entry Exec launch arguments', () => {
  it('replaces the URL field code with the URL as one argument', () => {
    expect(launchArgsFor('/usr/bin/firefox %u')).toEqual(['/usr/bin/firefox', URL])
    expect(launchArgsFor('chromium --new-window %U')).toEqual(['chromium', '--new-window', URL])
  })

  it('keeps quoted arguments with spaces and backslash escapes whole', () => {
    expect(launchArgsFor('"/opt/My Browser/browser" "--name=\\"x\\"" %u')).toEqual([
      '/opt/My Browser/browser',
      '--name="x"',
      URL
    ])
  })

  it('passes flatpak markers through and drops icon/caption codes', () => {
    expect(
      launchArgsFor('/usr/bin/flatpak run --command=aside app.Aside @@u %U @@ %i %c %k')
    ).toEqual(['/usr/bin/flatpak', 'run', '--command=aside', 'app.Aside', '@@u', URL, '@@'])
  })

  it('appends the URL when the entry has no URL field code, and unescapes %%', () => {
    expect(launchArgsFor('browser --zoom=100%%')).toEqual(['browser', '--zoom=100%', URL])
  })

  it('uses the URL once even when the entry repeats URL field codes', () => {
    expect(launchArgsFor('browser %u %U')).toEqual(['browser', URL])
  })

  it('rejects an unterminated quote', () => {
    expect(splitDesktopEntryExec('"/opt/browser %u')).toBeNull()
  })
})

describe('parseDesktopEntry', () => {
  it('reads the [Desktop Entry] group only and its http(s) handlers', () => {
    const entry = parseDesktopEntry(
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Aside',
        'Exec=aside %u',
        'MimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;',
        '',
        '[Desktop Action new-window]',
        'Name=New Window',
        'Exec=aside --new-window'
      ].join('\n')
    )
    expect(entry).toEqual({
      name: 'Aside',
      exec: 'aside %u',
      mimeTypes: ['text/html', 'x-scheme-handler/http', 'x-scheme-handler/https']
    })
  })

  it('skips hidden and non-application entries', () => {
    expect(
      parseDesktopEntry('[Desktop Entry]\nType=Application\nName=X\nExec=x\nNoDisplay=true')
    ).toBeNull()
    expect(parseDesktopEntry('[Desktop Entry]\nType=Link\nName=X\nExec=x')).toBeNull()
  })
})
