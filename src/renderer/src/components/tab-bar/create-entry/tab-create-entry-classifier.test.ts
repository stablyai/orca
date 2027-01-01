import { describe, expect, it, vi } from 'vitest'
import {
  runLaunchPromptWhenReady,
  createEmptyLaunchPromptSubmit
} from '../../agent/launch-prompt-send-gate'
import type { RuntimeFileListState } from '../../file-actions/quick-open/quick-open-file-list'
import { classifyTabEntryQuery, getTabEntryOptions } from './tab-create-entry-classifier'
import { ensureListedDomainParserLoaded } from './tab-create-entry-url-classification'
import {
  buildAgentPickerLaunchOptions,
  buildTabAgentLaunchOptionsFromRows,
  configuredAgentPickerLaunchOption,
  tabAgentLaunchOptionDisabled
} from './tab-agent-launch-options'
import {
  agentPickerEntriesFromRows,
  agentPickerComposerLaunchDraft,
  agentPickerDraft
} from '#shared/agent-launch/picker/agent-launch-picker'
import {
  agentPickerDefaultSurfaceReady,
  agentPickerLaunchDraftReady
} from '#shared/agent-launch/picker/agent-launch-picker-rows'

const EMPTY_FILES: RuntimeFileListState = {
  files: [],
  loading: false,
  loadError: null
}

it('holds implicit picker and omnibox launches until the host surface settles', () => {
  const [entry] = agentPickerEntriesFromRows(
    [{ kind: 'cli', agent: 'claude', chat: true }],
    ['claude'],
    () => ({ terminal: {}, structured: {} }),
    () => 'Claude',
    null
  )
  const pending = { ...entry, defaultSurfacePending: true }
  const [option] = buildAgentPickerLaunchOptions([pending])
  expect(agentPickerDefaultSurfaceReady(pending)).toBe(false)
  expect(tabAgentLaunchOptionDisabled(option)).toBe(true)
  expect(agentPickerDefaultSurfaceReady(pending, 'chat')).toBe(true)
  expect(agentPickerDefaultSurfaceReady(pending, 'terminal')).toBe(true)
  expect(
    tabAgentLaunchOptionDisabled(
      configuredAgentPickerLaunchOption(option, {
        agent: 'claude',
        surface: 'chat',
        choices: {}
      })
    )
  ).toBe(false)
  expect(
    tabAgentLaunchOptionDisabled(
      configuredAgentPickerLaunchOption(option, {
        agent: 'claude',
        surface: 'terminal',
        choices: {}
      })
    )
  ).toBe(false)
  const settled = { ...entry, defaultSurfacePending: false }
  expect(agentPickerDefaultSurfaceReady(settled)).toBe(true)
  expect(tabAgentLaunchOptionDisabled(buildAgentPickerLaunchOptions([settled])[0])).toBe(false)
})

it('keeps composer default intent pending and named surface buttons explicit', () => {
  const [entry] = agentPickerEntriesFromRows(
    [{ kind: 'cli', agent: 'claude', chat: true }],
    ['claude'],
    () => ({ terminal: {}, structured: {} }),
    () => 'Claude',
    null
  )
  const pending = { ...entry, defaultSurfacePending: true }
  const [option] = buildAgentPickerLaunchOptions([pending])
  const composer = agentPickerComposerLaunchDraft(
    pending,
    agentPickerDraft(pending),
    'terminal',
    false
  )
  expect(composer.surfaceImplicit).toBe(true)
  expect(agentPickerLaunchDraftReady(pending, composer)).toBe(false)
  expect(tabAgentLaunchOptionDisabled(configuredAgentPickerLaunchOption(option, composer))).toBe(
    true
  )
  const terminal = agentPickerComposerLaunchDraft(
    pending,
    agentPickerDraft(pending),
    'terminal',
    true
  )
  const chat = agentPickerComposerLaunchDraft(pending, agentPickerDraft(pending), 'chat', true)
  expect(terminal.surfaceImplicit).toBe(false)
  expect(chat.surfaceImplicit).toBe(false)
  expect(agentPickerLaunchDraftReady(pending, terminal)).toBe(true)
  expect(agentPickerLaunchDraftReady(pending, chat)).toBe(true)
  expect(tabAgentLaunchOptionDisabled(configuredAgentPickerLaunchOption(option, terminal))).toBe(
    false
  )
  expect(tabAgentLaunchOptionDisabled(configuredAgentPickerLaunchOption(option, chat))).toBe(false)
  const settled = { ...entry, defaultSurfacePending: false }
  expect(agentPickerLaunchDraftReady(settled, composer)).toBe(true)
  expect(
    tabAgentLaunchOptionDisabled(
      configuredAgentPickerLaunchOption(buildAgentPickerLaunchOptions([settled])[0], composer)
    )
  ).toBe(false)
})

it('resolves deferred implicit composer Send from the current host default', () => {
  const captured = { agent: 'claude' as const, surface: 'terminal' as const, choices: {} }
  const current = { defaultSurface: 'chat' as const }
  expect(agentPickerComposerLaunchDraft(current, captured, undefined, false)).toMatchObject({
    surface: 'chat',
    surfaceImplicit: true
  })
  expect(agentPickerComposerLaunchDraft(current, captured, 'terminal', true)).toMatchObject({
    surface: 'terminal',
    surfaceImplicit: false
  })
})

it('refuses pending composer Send before uploading attachments', () => {
  const upload = vi.fn(() => 'uploaded')
  const suppressed = vi.fn()
  const reportRefusal = vi.fn()
  const onRefused = (reason: 'default-surface-pending' | 'refused') => {
    if (reason === 'default-surface-pending') {
      suppressed()
    } else {
      reportRefusal()
    }
  }
  expect(
    runLaunchPromptWhenReady(
      {
        readLaunchReadiness: () => ({ ready: false, reason: 'default-surface-pending' })
      },
      upload,
      onRefused
    )
  ).toBe(false)
  expect(upload).not.toHaveBeenCalled()
  expect(suppressed).toHaveBeenCalledOnce()
  expect(reportRefusal).not.toHaveBeenCalled()
  expect(
    runLaunchPromptWhenReady(
      {
        readLaunchReadiness: () => ({ ready: false, reason: 'refused' })
      },
      upload,
      onRefused
    )
  ).toBe(false)
  expect(upload).not.toHaveBeenCalled()
  expect(suppressed).toHaveBeenCalledOnce()
  expect(reportRefusal).toHaveBeenCalledOnce()
  expect(
    runLaunchPromptWhenReady({ readLaunchReadiness: () => ({ ready: true }) }, upload, onRefused)
  ).toBe('uploaded')
})

it('reports empty-submit refusals and retains the draft after the host surface settles', () => {
  const launch = vi.fn(() => true)
  const clearDraft = vi.fn()
  const reportRefusal = vi.fn()
  createEmptyLaunchPromptSubmit(
    false,
    () =>
      Object.assign(launch, {
        readLaunchReadiness: () => ({ ready: false as const, reason: 'refused' as const })
      }),
    () => 'draft',
    clearDraft,
    reportRefusal
  )()
  expect(launch).not.toHaveBeenCalled()
  expect(clearDraft).not.toHaveBeenCalled()
  expect(reportRefusal).toHaveBeenCalledOnce()
})

it('keeps custom explicit surface options launchable while the host default is pending', () => {
  const [entry] = agentPickerEntriesFromRows(
    [{ kind: 'cli', agent: 'claude', chat: true }],
    ['claude'],
    () => ({ terminal: {}, structured: {} }),
    () => 'Claude',
    null
  )
  const implicit = buildAgentPickerLaunchOptions([{ ...entry, defaultSurfacePending: true }])[0]
  const explicit = buildTabAgentLaunchOptionsFromRows([
    { kind: 'chat', agent: 'custom-chat', custom: true, displayName: 'Custom Chat' },
    { kind: 'terminal', agent: 'custom-cli', custom: true, displayName: 'Custom Terminal' }
  ])
  expect(tabAgentLaunchOptionDisabled(implicit)).toBe(true)
  expect(explicit[0].setup).toBeUndefined()
  expect(explicit[1].setup).toBeUndefined()
  expect(tabAgentLaunchOptionDisabled(explicit[0])).toBe(false)
  expect(tabAgentLaunchOptionDisabled(explicit[1])).toBe(false)
})

describe('tab create entry file:// classification', () => {
  it('classifies local file:// links across extensions, folders, Windows drive paths, and #fragments', () => {
    expect(classifyTabEntryQuery('file:///tmp/example.pdf', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.pdf'
    })
    expect(classifyTabEntryQuery('file:///tmp/example.png', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.png'
    })
    expect(classifyTabEntryQuery('file:///tmp/example.txt', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.txt'
    })
    expect(classifyTabEntryQuery('file:///tmp/example.html', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.html'
    })
    expect(classifyTabEntryQuery('file://localhost/tmp/example.pdf#page=2', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.pdf',
      hash: '#page=2'
    })
    expect(classifyTabEntryQuery('file:///tmp/my%20folder/', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/my folder/'
    })
    expect(classifyTabEntryQuery('file:///C:/Users/example/report.pdf', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: 'C:/Users/example/report.pdf'
    })
    expect(classifyTabEntryQuery('file://C:/Users/example/page.html', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: 'C:/Users/example/page.html'
    })
    expect(classifyTabEntryQuery('file:///C:/Users/example/docs/', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: 'C:/Users/example/docs/'
    })
    expect(classifyTabEntryQuery('file:///tmp/example.pdf#page=2', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.pdf',
      hash: '#page=2'
    })
    expect(classifyTabEntryQuery('file:///tmp/example.pdf#page=2&zoom=150', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.pdf',
      hash: '#page=2&zoom=150'
    })
    expect(classifyTabEntryQuery('file:///tmp/a%23b.pdf#page=2', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/a#b.pdf',
      hash: '#page=2'
    })
    expect(
      classifyTabEntryQuery('file:///C:/Users/example/report.pdf#page=3', EMPTY_FILES)
    ).toEqual({
      kind: 'file-url',
      filePath: 'C:/Users/example/report.pdf',
      hash: '#page=3'
    })
    expect(classifyTabEntryQuery('file:///tmp/example.pdf#', EMPTY_FILES)).toEqual({
      kind: 'file-url',
      filePath: '/tmp/example.pdf'
    })
  })

  it('rejects non-local, malformed, query-bearing, and unsafe file:// links plus unsupported schemes', () => {
    const rejected = [
      'file://',
      'file://#page=2',
      'file:/tmp/example.pdf',
      'file://example.com/tmp/example.pdf',
      'file:////server/share/example.pdf',
      'file:///tmp/a%2fb.pdf',
      'file:///tmp/a%5cb.pdf',
      'file:///tmp/a\nb.pdf',
      'file:///tmp/a%00b.pdf',
      'file:///tmp/example.pdf#a\nb',
      'file:///tmp/example.pdf#%0a',
      'file:///tmp/example.pdf#%00',
      'file:///tmp/example.pdf?page=2',
      'file:///tmp/example.pdf?page=2#top',
      'file:///tmp/example.pdf?',
      'about:blank',
      'data:text/plain,hello',
      'chrome://settings'
    ]
    for (const input of rejected) {
      expect(classifyTabEntryQuery(input, EMPTY_FILES), input).toEqual({
        kind: 'blocked',
        message: 'Enter an http:// or https:// URL.'
      })
    }
  })
})

describe('tab create entry .local / .localhost folder file creation', () => {
  it('does not offer create-file for bare local hosts, public/loopback URLs, explicit schemes, ports, queries, fragments, unsafe paths, loading/error states, or without a workspace', async () => {
    await ensureListedDomainParserLoaded()

    const urlOnlyInputs = [
      'myapp.local',
      'app.localhost',
      'api.localhost:3000',
      'localhost/new.ts',
      '127.0.0.1/new.ts',
      'foo.com/bar.ts',
      'site.local:3000/new.ts',
      'site.local:80/new.ts',
      'site.local:443/new.ts',
      'site.local./new.ts',
      'https://site.local/new.ts',
      'http://site.local/new.ts',
      'site.local/new.ts?a=1',
      'site.local/new.ts#hash',
      'site.local/',
      'site.local/dir/',
      'site.local/../secret.ts',
      'site.local/./new.ts',
      'site.local//new.ts',
      'site.local/~/new.ts'
    ]
    for (const input of urlOnlyInputs) {
      const kinds = getTabEntryOptions(input, EMPTY_FILES).map((o) => o.classification.kind)
      expect(kinds, input).not.toContain('new-file')
    }

    expect(
      getTabEntryOptions('site.local/new.ts', {
        files: [],
        loading: true,
        loadError: null
      }).map((o) => o.classification.kind)
    ).not.toContain('new-file')

    expect(
      getTabEntryOptions('site.local/new.ts', {
        files: [],
        loading: false,
        loadError: 'failed'
      }).map((o) => o.classification.kind)
    ).not.toContain('new-file')

    expect(
      getTabEntryOptions('site.local/new.ts', EMPTY_FILES, 4, { hasWorkspace: false }).map(
        (o) => o.classification
      )
    ).toEqual([{ kind: 'host-url', url: 'http://site.local/new.ts' }])

    expect(
      getTabEntryOptions('src/new.ts', EMPTY_FILES, 4, { hasWorkspace: false }).map(
        (o) => o.classification.kind
      )
    ).not.toContain('new-file')
  })
})

describe('tab create entry file locations', () => {
  it('opens a listed file at its line instead of creating a file named after the location', async () => {
    await ensureListedDomainParserLoaded()
    const files = {
      ...EMPTY_FILES,
      files: [
        'src/cart.ts',
        'packages/web/src/app.ts',
        'docs/plan:12.md',
        'log/cart.ts:12',
        'conf/localhost',
        'conf/example.com',
        'src/max.ts',
        'src/Main.java',
        'src/main.rs',
        'src/cart.go'
      ]
    }
    const optionsFor = (query: string) =>
      getTabEntryOptions(query, files, 4, { allowAbsolutePaths: true }).map(
        ({ classification }) => classification
      )

    expect(optionsFor('src/cart.ts:12:3')[0]).toMatchObject({
      relativePath: 'src/cart.ts',
      location: { line: 12, column: 3 }
    })
    expect(optionsFor('src/app.ts(4,1)')[0]).toMatchObject({
      relativePath: 'packages/web/src/app.ts',
      location: { line: 4, column: 1 }
    })
    expect(optionsFor('/repo/src/cart.ts:12')).toMatchObject([
      { kind: 'absolute-file', filePath: '/repo/src/cart.ts', location: { line: 12 } }
    ])
    expect(optionsFor('src/missing.ts:12').map(({ kind }) => kind)).toEqual(['search'])
    // `src/cart.ts` only resembles this name.
    for (const query of ['src/car.ts:12', './src/car.ts:12', 'max(1,2)']) {
      expect(optionsFor(query)[0]).toMatchObject({ kind: 'search' })
    }
    expect(optionsFor('./src/cart.ts:12')[0]).toMatchObject({
      relativePath: 'src/cart.ts',
      location: { line: 12 }
    })
    for (const [query, relativePath] of [
      ['docs/plan:12.md', 'docs/plan:12.md'],
      ['cart.ts:12', 'log/cart.ts:12']
    ]) {
      const [first] = optionsFor(query)
      expect(first).toMatchObject({ kind: 'existing-file', relativePath })
      expect(first).not.toHaveProperty('location')
    }
    // `.java`, `.rs` and `.go` names also read as web addresses.
    for (const [query, relativePath, url] of [
      ['Main.java:12', 'src/Main.java', 'https://main.java:12/'],
      ['main.rs:12', 'src/main.rs', 'https://main.rs:12/'],
      ['cart.go:12', 'src/cart.go', 'https://cart.go:12/']
    ]) {
      expect(optionsFor(query)).toMatchObject([
        { kind: 'existing-file', relativePath, location: { line: 12 } },
        { kind: 'host-url', url }
      ])
    }
    expect(optionsFor('localhost:3000')).toMatchObject([
      { kind: 'host-url', url: 'http://localhost:3000/' },
      { relativePath: 'conf/localhost' }
    ])
    expect(optionsFor('example.com:8080')[0]).toEqual({
      kind: 'host-url',
      url: 'https://example.com:8080/'
    })
  })

  it('opens a listed file at its line when its name has no known extension', async () => {
    await ensureListedDomainParserLoaded()
    const files = {
      ...EMPTY_FILES,
      files: ['Makefile', 'docker/Dockerfile', 'src/main.c', 'include/util.h']
    }
    const optionsFor = (query: string) =>
      getTabEntryOptions(query, files, 4, { allowAbsolutePaths: true }).map(
        ({ classification }) => classification
      )

    // `makefile:` and `main.c:` read as a URL scheme.
    for (const [query, relativePath, location] of [
      ['Makefile:30', 'Makefile', { line: 30 }],
      ['Dockerfile:12', 'docker/Dockerfile', { line: 12 }],
      ['main.c:42:5', 'src/main.c', { line: 42, column: 5 }],
      ['util.h:7', 'include/util.h', { line: 7 }]
    ] as const) {
      expect(optionsFor(query)[0]).toMatchObject({ kind: 'existing-file', relativePath, location })
    }
    // No listed file has these names, so they are still a scheme.
    for (const query of ['Gemfile:4', 'javascript:alert(1)']) {
      expect(optionsFor(query)).toMatchObject([{ kind: 'blocked' }])
    }
  })

  it.each([
    ['"src/my file.ts"', 'src/my file.ts'],
    ['"./src/cart.ts"', 'src/cart.ts']
  ])('opens the listed relative path for %s', (query, relativePath) => {
    const files = { ...EMPTY_FILES, files: [relativePath] }
    expect(classifyTabEntryQuery(query, files)).toEqual({
      kind: 'existing-file',
      matchKind: 'exact-path',
      relativePath
    })
  })

  it('opens an exact quoted basename without promoting a quoted partial filename', () => {
    const files = { ...EMPTY_FILES, files: ['lib/configuration.ts'] }
    expect(classifyTabEntryQuery('"configuration.ts"', files)).toEqual({
      kind: 'existing-file',
      matchKind: 'exact-basename',
      relativePath: 'lib/configuration.ts'
    })
    expect(classifyTabEntryQuery('"config"', files)).toMatchObject({
      kind: 'search',
      query: '"config"'
    })
  })

  it('opens an absolute path pasted with quotes as the same file', () => {
    const optionsFor = (query: string) =>
      getTabEntryOptions(query, EMPTY_FILES, 4, {
        allowAbsolutePaths: true,
        localPlatform: 'windows'
      }).map(({ classification }) => classification)

    expect(optionsFor('"C:\\repo\\src\\cart.ts"')).toEqual([
      { kind: 'absolute-file', filePath: 'C:/repo/src/cart.ts' }
    ])
    expect(optionsFor('"C:\\repo\\my app\\cart.ts:12"')).toEqual([
      {
        kind: 'absolute-file',
        filePath: 'C:/repo/my app/cart.ts',
        location: { pathQuery: 'C:\\repo\\my app\\cart.ts', line: 12 }
      }
    ])
    expect(optionsFor('"hello world"')[0]).toEqual({
      kind: 'search',
      engine: 'google',
      query: '"hello world"'
    })
    expect(optionsFor('"/etc/passwd" vs "/etc/shadow"')).toContainEqual({
      kind: 'search',
      engine: 'google',
      query: '"/etc/passwd" vs "/etc/shadow"'
    })
  })

  it('opens an http(s) URL pasted with quotes or brackets and keeps any other quoted text', () => {
    const first = (query: string) => {
      const [option] = getTabEntryOptions(query, EMPTY_FILES)
      return option.classification
    }

    for (const [query, url] of [
      ['"https://example.com/docs"', 'https://example.com/docs'],
      ["'http://localhost:3000'", 'http://localhost:3000/'],
      ['<https://example.com/a?b=1>', 'https://example.com/a?b=1'],
      ['(https://example.com/x)', 'https://example.com/x'],
      ['(https://example.com/Foo_(bar))', 'https://example.com/Foo_(bar)'],
      ['https://example.com/Foo_(bar)', 'https://example.com/Foo_(bar)']
    ]) {
      expect(first(query)).toEqual({ kind: 'explicit-url', url })
    }
    expect(first('"hello world"')).toMatchObject({ kind: 'search', query: '"hello world"' })
    expect(first('"src/new.ts"')).toEqual({ kind: 'new-file', relativePath: '"src/new.ts"' })
  })
})
