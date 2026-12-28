// Guards unified diff parser integrity: line numbering, renames, binary/no-newline markers, C-quoted paths, and fold thresholds.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'

vi.mock('./repository-ref', () => ({
  getGiteaRepoRef: async () => ({
    host: 'gitea.example',
    owner: 'team',
    repo: 'repo',
    apiBaseUrl: 'https://gitea.example/api/v1',
    webBaseUrl: 'https://gitea.example',
    explicitHttpRemote: true
  })
}))
vi.mock('./auth-config', () => ({
  giteaApiBaseUrlForRepo: async () => 'https://gitea.example/api/v1',
  getGiteaAuthConfig: async () => ({ apiBaseUrl: null, token: null }),
  giteaAuthHeadersForBaseUrl: () => ({})
}))

import { GiteaRequestError, requestTextAtBase } from './api-request'
import {
  countGiteaDiffLines,
  getGiteaPullRequestDiff,
  parseGiteaUnifiedDiff,
  presentGiteaDiffFile,
  COLLAPSED_DIFF_LINES
} from './pull-request-diff'
import { getGiteaPullRequestFiles, mapGiteaPrFile } from './pull-request-files'

const DIFF = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -3,2 +3,4 @@ export function main()',
  ' import a',
  '-old line',
  '+new line',
  '+another',
  ' context',
  '\\ No newline at end of file',
  '@@ -20,1 +22,2 @@',
  ' tail',
  '+tail2',
  'diff --git a/old name.txt b/new name.txt',
  'similarity index 90%',
  'rename from old name.txt',
  'rename to new name.txt',
  '@@ -1 +1 @@',
  '-a',
  '+b',
  'diff --git a/logo.png b/logo.png',
  'index 333..444 100644',
  'Binary files a/logo.png and b/logo.png differ',
  'diff --git a/added.ts b/added.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/added.ts',
  '@@ -0,0 +1,1 @@',
  '+hello',
  'diff --git a/gone.ts b/gone.ts',
  'deleted file mode 100644',
  '--- a/gone.ts',
  '+++ /dev/null',
  '@@ -1,1 +0,0 @@',
  '-bye',
  ''
].join('\n')

describe('parseGiteaUnifiedDiff', () => {
  const files = parseGiteaUnifiedDiff(DIFF)

  it('numbers every line on its own side across hunks', () => {
    const app = files[0]!
    expect(app.path).toBe('src/app.ts')
    expect(app.status).toBe('modified')
    expect(app.hunks).toHaveLength(2)
    expect(
      app.hunks[0]!.lines.map((line) => [line.kind, line.oldLineNumber, line.newLineNumber])
    ).toEqual([
      ['context', 3, 3],
      ['delete', 4, null],
      ['add', null, 4],
      ['add', null, 5],
      ['context', 5, 6]
    ])
    expect(
      app.hunks[1]!.lines.map((line) => [line.kind, line.oldLineNumber, line.newLineNumber])
    ).toEqual([
      ['context', 20, 22],
      ['add', null, 23]
    ])
    expect(app.additions).toBe(3)
    expect(app.deletions).toBe(1)
  })

  it('marks the line before a no-newline marker and folds the hunk count into additions', () => {
    const app = files[0]!
    expect(app.hunks[0]!.lines.at(-1)!.noFinalNewline).toBe(true)
    expect(app.hunks[0]!.lines[0]!.noFinalNewline).toBeUndefined()
  })

  it('reports renames with their previous path, binary files, additions and deletions', () => {
    const [, renamed, binary, added, removed] = files
    expect(renamed).toMatchObject({
      path: 'new name.txt',
      oldPath: 'old name.txt',
      status: 'renamed'
    })
    expect(renamed!.hunks[0]!.lines).toHaveLength(2)
    expect(binary).toMatchObject({
      path: 'logo.png',
      isBinary: true,
      status: 'modified',
      hunks: []
    })
    expect(added).toMatchObject({ path: 'added.ts', status: 'added' })
    expect(added!.hunks[0]!.lines[0]).toEqual({
      kind: 'add',
      text: 'hello',
      oldLineNumber: null,
      newLineNumber: 1
    })
    expect(removed).toMatchObject({ path: 'gone.ts', status: 'removed' })
  })

  it('reads an empty context line that lost its leading space as context', () => {
    const [file] = parseGiteaUnifiedDiff(
      ['diff --git a/a b/a', '@@ -1,2 +1,2 @@', ' x', '', ' y', ''].join('\n')
    )
    expect(file!.hunks[0]!.lines.map((line) => [line.kind, line.text, line.newLineNumber])).toEqual(
      [
        ['context', 'x', 1],
        ['context', '', 2],
        ['context', 'y', 3]
      ]
    )
  })

  it('decodes a C-quoted path', () => {
    const [file] = parseGiteaUnifiedDiff(
      ['diff --git "a/\\303\\251.md" "b/\\303\\251.md"', '@@ -1 +1 @@', '-x', '+y', ''].join('\n')
    )
    expect(file!.path).toBe('é.md')
  })

  it('keeps unquoted binary paths containing " b/" intact', () => {
    const [file] = parseGiteaUnifiedDiff(
      [
        'diff --git a/x b/y b/x b/y',
        'index 111..222 100644',
        'Binary files a/x b/y and b/x b/y differ',
        ''
      ].join('\n')
    )
    expect(file).toMatchObject({ path: 'x b/y', oldPath: null, isBinary: true })
  })

  it('preserves leading and trailing whitespace in diff paths', () => {
    const [file] = parseGiteaUnifiedDiff(
      [
        'diff --git a/ name.txt  b/ name.txt ',
        '--- a/ name.txt ',
        '+++ b/ name.txt ',
        '@@ -1 +1 @@',
        '-a',
        '+b',
        ''
      ].join('\n')
    )
    expect(file).toMatchObject({ path: ' name.txt ', oldPath: null })
  })
})

describe('getGiteaPullRequestDiff and getGiteaPullRequestFiles head binding', () => {
  const HEAD_A = 'a'.repeat(40)
  const HEAD_B = 'b'.repeat(40)

  afterEach(() => {
    setMainHttpClient(null)
    vi.clearAllMocks()
  })

  it('rejects diff reads with 409 when PR head moves during the read', async () => {
    let prCalls = 0
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (input) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/pulls/7.diff')) {
          return new Response('diff --git a/f.ts b/f.ts\n@@ -1 +1 @@\n-a\n+b\n', { status: 200 })
        }
        prCalls += 1
        return new Response(
          JSON.stringify({ number: 7, head: { sha: prCalls === 1 ? HEAD_A : HEAD_B } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    })
    await expect(getGiteaPullRequestDiff({ repoPath: '/repo', number: 7 })).rejects.toMatchObject({
      name: 'GiteaRequestError',
      status: 409
    })
  })

  it('rejects diff reads with 409 before fetching when caller headSha is stale', async () => {
    let diffFetched = false
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (input) => {
        if (new URL(String(input)).pathname.endsWith('.diff')) {
          diffFetched = true
        }
        return new Response(JSON.stringify({ number: 7, head: { sha: HEAD_B } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
    })
    await expect(
      getGiteaPullRequestDiff({ repoPath: '/repo', number: 7, headSha: HEAD_A })
    ).rejects.toMatchObject({ name: 'GiteaRequestError', status: 409 })
    expect(diffFetched).toBe(false)
  })

  it('preserves leading whitespace when looking up filePath in diff and files', async () => {
    expect(mapGiteaPrFile({ filename: ' name', previous_filename: ' old' })).toMatchObject({
      path: ' name',
      oldPath: ' old'
    })
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (input) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/pulls/7.diff')) {
          return new Response(
            [
              'diff --git a/ name b/ name',
              '--- a/ name',
              '+++ b/ name',
              '@@ -1 +1 @@',
              '-old',
              '+new',
              ''
            ].join('\n'),
            { status: 200 }
          )
        }
        return new Response(JSON.stringify({ number: 7, head: { sha: HEAD_A } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
    })
    const result = await getGiteaPullRequestDiff({
      repoPath: '/repo',
      number: 7,
      headSha: HEAD_A,
      filePath: ' name'
    })
    expect(result).toMatchObject({ headSha: HEAD_A, file: { path: ' name' } })
  })

  it('rejects files reads with 409 when PR head moves during pagination', async () => {
    let prCalls = 0
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (input) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/files')) {
          return new Response(JSON.stringify([{ filename: 'a.ts', status: 'modified' }]), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
        }
        prCalls += 1
        return new Response(
          JSON.stringify({ number: 7, head: { sha: prCalls === 1 ? HEAD_A : HEAD_B } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    })
    await expect(getGiteaPullRequestFiles({ repoPath: '/repo', number: 7 })).rejects.toMatchObject({
      name: 'GiteaRequestError',
      status: 409
    })
  })

  it('cancels a streamed text response as soon as accumulated bytes exceed maxBytes', async () => {
    let cancelled = false
    let pulls = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1
        if (pulls > 10) {
          controller.close()
          return
        }
        controller.enqueue(new Uint8Array(64).fill(97))
      },
      cancel() {
        cancelled = true
      }
    })
    setMainHttpClient({
      proxySession: () => null,
      fetch: async () => new Response(stream, { status: 200 })
    })
    await expect(
      requestTextAtBase('https://gitea.example/api/v1', '/repos/t/r/pulls/1.diff', {}, 100)
    ).rejects.toBeInstanceOf(GiteaRequestError)
    expect(cancelled).toBe(true)
    expect(pulls).toBeLessThan(10)
  })

  it('rejects a response whose decoded UTF-8 bytes exceed maxBytes after U+FFFD expansion', async () => {
    const raw = new Uint8Array(151)
    raw.fill(97, 0, 51)
    raw.fill(0xff, 51)
    setMainHttpClient({
      proxySession: () => null,
      fetch: async () => new Response(raw, { status: 200 })
    })
    await expect(
      requestTextAtBase('https://gitea.example/api/v1', '/repos/t/r/pulls/1.diff', {}, 151)
    ).rejects.toMatchObject({
      name: 'GiteaRequestError',
      message: 'Gitea returned a diff that is too large to read on a phone'
    })
  })
})

describe('presentGiteaDiffFile', () => {
  function bigFile(lineCount: number) {
    const text = ['diff --git a/big b/big', '@@ -1,1 +1,1 @@']
    for (let i = 0; i < lineCount; i++) {
      text.push(`+line ${i}`)
    }
    return parseGiteaUnifiedDiff(`${text.join('\n')}\n`)[0]!
  }

  it('folds a large diff until asked to expand', () => {
    const file = bigFile(COLLAPSED_DIFF_LINES + 1)
    expect(countGiteaDiffLines(file)).toBe(COLLAPSED_DIFF_LINES + 1)
    expect(presentGiteaDiffFile(file, false)).toMatchObject({
      collapsed: true,
      truncated: false,
      hunks: []
    })
    const expanded = presentGiteaDiffFile(file, true)
    expect(expanded).toMatchObject({ collapsed: false, truncated: false })
    expect(countGiteaDiffLines(expanded)).toBe(COLLAPSED_DIFF_LINES + 1)
  })

  it('keeps a small diff whole without an expand', () => {
    const file = bigFile(10)
    expect(presentGiteaDiffFile(file, false)).toMatchObject({ collapsed: false, truncated: false })
    expect(countGiteaDiffLines(presentGiteaDiffFile(file, false))).toBe(10)
  })
})
