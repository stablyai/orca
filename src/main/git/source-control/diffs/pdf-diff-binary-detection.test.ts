// Real Git: a PDF whose first 8 KB hold no NUL (text objects, XMP) still diffs as a previewable binary.
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getBranchDiff } from '../comparisons/branch-diff'
import { getCommitDiff } from '../comparisons/commit-diff'
import { getDiff } from './file-diff'

installRealWorkerThreadChildProcesses()

let repo: string
const git = async (args: string[]) =>
  (
    await gitExecFileAsync(
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args
      ],
      { cwd: repo }
    )
  ).stdout.trim()

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'orca-pdf-diff-'))
  await git(['init', '-q'])
})
afterEach(async () => {
  await removeTree(repo)
})

/** Header, binary marker, about 12 KB of XMP text, then a stream with NUL bytes. */
function pdf(title: string, earlyNul = false): Buffer {
  const xmp = `<x:xmpmeta><dc:title>${title}</dc:title>${'<rdf:li>metadata</rdf:li>\n'.repeat(500)}</x:xmpmeta>`
  return Buffer.concat([
    Buffer.from(`%PDF-1.7\n%${earlyNul ? '\0' : '\xE2\xE3\xCF\xD3'}\n`, 'latin1'),
    Buffer.from(`1 0 obj\n<< /Type /Metadata /Subtype /XML >>\nstream\n${xmp}\nendstream\n`),
    Buffer.from('2 0 obj\n<< /Length 8 >>\nstream\n', 'latin1'),
    Buffer.from([0, 1, 2, 0, 3, 4, 0, 5]),
    Buffer.from('\nendstream\n%%EOF\n', 'latin1')
  ])
}

async function commitChange(path: string, before: Buffer | string, after: Buffer | string) {
  await writeFile(join(repo, path), before)
  await git(['add', '--', path])
  await git(['commit', '-qm', 'before'])
  const parent = await git(['rev-parse', 'HEAD'])
  await writeFile(join(repo, path), after)
  await git(['add', '--', path])
  await git(['commit', '-qm', 'after'])
  const head = await git(['rev-parse', 'HEAD'])
  return { parent, head }
}

it('diffs a changed PDF with no early NUL as binary in branch, commit and working-tree diffs', async () => {
  expect(pdf('Q1').subarray(0, 8192).includes(0)).toBe(false)
  const { parent, head } = await commitChange('report.pdf', pdf('Q1'), pdf('Q2'))

  expect(
    await getBranchDiff(repo, { headOid: head, mergeBase: parent, filePath: 'report.pdf' })
  ).toMatchObject({
    kind: 'binary',
    isImage: true,
    mimeType: 'application/pdf',
    modifiedContent: pdf('Q2').toString('base64')
  })
  expect(
    await getCommitDiff(repo, { commitOid: head, parentOid: parent, filePath: 'report.pdf' })
  ).toMatchObject({ kind: 'binary' })
  await writeFile(join(repo, 'report.pdf'), pdf('Q3'))
  expect(await getDiff(repo, 'report.pdf', false)).toMatchObject({ kind: 'binary' })
})

it('keeps a text file that starts with %PDF- as text, and a PDF with an early NUL as binary', async () => {
  const text = await commitChange(
    'notes.txt',
    '%PDF-1.7 checklist\none\n',
    '%PDF-1.7 checklist\ntwo\n'
  )
  expect(
    await getBranchDiff(repo, { headOid: text.head, mergeBase: text.parent, filePath: 'notes.txt' })
  ).toMatchObject({ kind: 'text', modifiedContent: '%PDF-1.7 checklist\ntwo\n' })

  const nul = await commitChange('scan.pdf', pdf('A', true), pdf('B', true))
  expect(
    await getBranchDiff(repo, { headOid: nul.head, mergeBase: nul.parent, filePath: 'scan.pdf' })
  ).toMatchObject({ kind: 'binary' })
})
