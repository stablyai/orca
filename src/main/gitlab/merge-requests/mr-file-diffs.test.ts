import { beforeEach, expect, it, vi } from 'vitest'
import { fetchMRFiles } from './mr-file-diffs'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

function glabFailure(stderr: string, stdout: string): Error {
  return Object.assign(new Error('Command failed: glab api'), { stderr, stdout })
}

const changedFile = {
  old_path: 'src/app.ts',
  new_path: 'src/app.ts',
  diff: '@@ -1 +1 @@\n-old\n+new\n'
}

beforeEach(() => {
  vi.mocked(glabExecFileAsync).mockReset()
})

it('reads the changes route on GitLab before 15.7 and remembers the host', async () => {
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    if (args.some((arg) => arg.includes('/diffs'))) {
      throw glabFailure('glab: HTTP 404\n', '{"error":"404 Not Found"}')
    }
    return { stdout: JSON.stringify({ changes: [changedFile], overflow: false }), stderr: '' }
  })
  const projectRef = { host: 'gitlab.legacy.example', path: 'team/app' }

  const expected = [{ path: 'src/app.ts', status: 'modified', additions: 1, deletions: 1 }]
  await expect(fetchMRFiles('/repo', projectRef, 7)).resolves.toMatchObject(expected)
  await expect(fetchMRFiles('/repo', projectRef, 8)).resolves.toMatchObject(expected)

  const endpoints = vi.mocked(glabExecFileAsync).mock.calls.map(([args]) => args.at(-1))
  expect(endpoints).toEqual([
    'projects/team%2Fapp/merge_requests/7/diffs?per_page=100',
    'projects/team%2Fapp/merge_requests/7/changes',
    'projects/team%2Fapp/merge_requests/8/changes'
  ])
})

it('pages through up to 100 files on a host that rejects per_page=100', async () => {
  const changedFiles = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ ...changedFile, new_path: `src/f${index}.ts` }))
  const filesByMR = new Map([
    [9, changedFiles(45)],
    [10, changedFiles(130)]
  ])
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    const endpoint = args.at(-1) ?? ''
    const match = /merge_requests\/(\d+)\/diffs\?per_page=(\d+)(?:&page=(\d+))?$/.exec(endpoint)
    if (!match || match[2] === '100') {
      throw glabFailure('glab: HTTP 400\n', '{"error":"per_page does not have a valid value"}')
    }
    const start = (Number(match[3]) - 1) * 20
    const rows = filesByMR.get(Number(match[1]))?.slice(start, start + 20) ?? []
    return { stdout: JSON.stringify(rows), stderr: '' }
  })
  const projectRef = { host: 'gitlab.capped-many.example', path: 'team/app' }

  const fortyFive = await fetchMRFiles('/repo', projectRef, 9)
  const capped = await fetchMRFiles('/repo', projectRef, 10)

  expect(fortyFive.map((file) => file.path)).toEqual(changedFiles(45).map((file) => file.new_path))
  expect(capped.map((file) => file.path)).toEqual(changedFiles(100).map((file) => file.new_path))
  const endpoints = vi.mocked(glabExecFileAsync).mock.calls.map(([args]) => args.at(-1))
  expect(endpoints).toEqual([
    'projects/team%2Fapp/merge_requests/9/diffs?per_page=100',
    ...[1, 2, 3].map(
      (page) => `projects/team%2Fapp/merge_requests/9/diffs?per_page=20&page=${page}`
    ),
    ...[1, 2, 3, 4, 5].map(
      (page) => `projects/team%2Fapp/merge_requests/10/diffs?per_page=20&page=${page}`
    )
  ])
})

it('pages at 20 after HTTP 500 without remembering the host', async () => {
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    const endpoint = args.at(-1) ?? ''
    if (endpoint.includes('diffs?per_page=100')) {
      throw glabFailure('glab: HTTP 500\n', '{"message":"500 Internal Server Error"}')
    }
    if (endpoint.includes('diffs?per_page=20')) {
      return { stdout: JSON.stringify([changedFile]), stderr: '' }
    }
    throw glabFailure('glab: unexpected endpoint\n', '')
  })
  const projectRef = { host: 'gitlab.capped-500.example', path: 'team/app' }

  const expected = [{ path: 'src/app.ts', status: 'modified', additions: 1, deletions: 1 }]
  await expect(fetchMRFiles('/repo', projectRef, 12)).resolves.toMatchObject(expected)
  await expect(fetchMRFiles('/repo', projectRef, 13)).resolves.toMatchObject(expected)

  const endpoints = vi.mocked(glabExecFileAsync).mock.calls.map(([args]) => args.at(-1))
  expect(endpoints).toEqual([
    'projects/team%2Fapp/merge_requests/12/diffs?per_page=100',
    'projects/team%2Fapp/merge_requests/12/diffs?per_page=20&page=1',
    'projects/team%2Fapp/merge_requests/13/diffs?per_page=100',
    'projects/team%2Fapp/merge_requests/13/diffs?per_page=20&page=1'
  ])
})

it('ignores per_page and HTTP status text in a partial diff left on stdout', async () => {
  const partialDiff =
    '[{"old_path":"api.ts","new_path":"api.ts","diff":"+// per_page HTTP 400 HTTP 404'
  const killed = glabFailure('', partialDiff)
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    const endpoint = args.at(-1) ?? ''
    if (endpoint.includes('diffs?per_page=100')) {
      throw killed
    }
    return { stdout: JSON.stringify({ changes: [changedFile], overflow: false }), stderr: '' }
  })
  const projectRef = { host: 'gitlab.partial.example', path: 'team/app' }

  await expect(fetchMRFiles('/repo', projectRef, 14)).rejects.toBe(killed)
  await expect(fetchMRFiles('/repo', projectRef, 15)).rejects.toBe(killed)

  const endpoints = vi.mocked(glabExecFileAsync).mock.calls.map(([args]) => args.at(-1))
  expect(endpoints).toEqual([
    'projects/team%2Fapp/merge_requests/14/diffs?per_page=100',
    'projects/team%2Fapp/merge_requests/15/diffs?per_page=100'
  ])
})

it('keeps GitLab binary and too-large flags apart from an empty rename diff', async () => {
  const rows = [
    { old_path: 'a.png', new_path: 'a.png', diff: '', binary: true },
    { old_path: 'big.json', new_path: 'big.json', diff: '', too_large: true },
    { old_path: 'old.ts', new_path: 'new.ts', diff: '', renamed_file: true }
  ]
  vi.mocked(glabExecFileAsync).mockResolvedValue({ stdout: JSON.stringify(rows), stderr: '' })
  const files = await fetchMRFiles('/repo', { host: 'gitlab.flags.example', path: 'team/app' }, 3)
  expect(
    files.map(({ path, isBinary, binary, tooLarge }) => ({ path, isBinary, binary, tooLarge }))
  ).toEqual([
    { path: 'a.png', isBinary: true, binary: true, tooLarge: undefined },
    { path: 'big.json', isBinary: true, binary: undefined, tooLarge: true },
    { path: 'new.ts', isBinary: true, binary: undefined, tooLarge: undefined }
  ])
})

it('keeps the same file flags when GitLab before 15.7 answers on the changes route', async () => {
  const rows = [
    { old_path: 'a.png', new_path: 'a.png', diff: '', binary: true },
    { old_path: 'big.json', new_path: 'big.json', diff: '', too_large: true },
    { old_path: 'old.ts', new_path: 'new.ts', diff: '', renamed_file: true }
  ]
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    if (args.some((arg) => arg.includes('/diffs'))) {
      throw glabFailure('glab: HTTP 404\n', '{"error":"404 Not Found"}')
    }
    return { stdout: JSON.stringify({ changes: rows }), stderr: '' }
  })
  const files = await fetchMRFiles(
    '/repo',
    { host: 'gitlab.old-flags.example', path: 'team/app' },
    4
  )
  expect(
    files.map(({ path, oldPath, binary, tooLarge }) => ({ path, oldPath, binary, tooLarge }))
  ).toEqual([
    { path: 'a.png', oldPath: undefined, binary: true, tooLarge: undefined },
    { path: 'big.json', oldPath: undefined, binary: undefined, tooLarge: true },
    { path: 'new.ts', oldPath: 'old.ts', binary: undefined, tooLarge: undefined }
  ])
})
