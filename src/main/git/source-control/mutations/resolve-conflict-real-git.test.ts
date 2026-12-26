import { existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getConflictResolutions } from '../../../../shared/source-control/listing/source-control-entry-actions'
import { getStatus } from '../status/status-read'
import { findLeftoverConflictMarkers } from './leftover-conflict-markers'
import { createConflictingRebaseRepo } from './rebase-real-git.test-fixture'
import { resolveConflict } from './staging'

describe('resolveConflict on a real merge conflict', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  /** Merging main into feature leaves a.txt both modified and new.txt both added. */
  function createMergeConflicts() {
    const { repoPath, git, write } = createConflictingRebaseRepo(tempPaths)
    for (const branch of ['main', 'feature']) {
      git('checkout', '--quiet', branch)
      write('new.txt', `${branch}\n`)
      git('add', 'new.txt')
      git('commit', '--quiet', '-m', `${branch} new`)
    }
    expect(() => git('merge', 'main')).toThrow()
    return { repoPath, git, write }
  }

  it.each([
    { path: 'a.txt', kind: 'both_modified', file: 'present', resolution: 'mark_resolved' },
    { path: 'new.txt', kind: 'both_added', file: 'present', resolution: 'mark_resolved' },
    { path: 'a.txt', kind: 'both_modified', file: 'missing', resolution: 'keep_deletion' },
    { path: 'new.txt', kind: 'both_added', file: 'missing', resolution: 'keep_deletion' }
  ] as const)(
    '$kind with the file $file offers and applies only $resolution',
    async ({ path, kind, file, resolution }) => {
      const { repoPath, git, write } = createMergeConflicts()
      if (file === 'missing') {
        unlinkSync(join(repoPath, path))
      } else {
        write(path, 'resolved\n')
      }

      const before = (await getStatus(repoPath)).entries.find((e) => e.path === path)
      expect(before).toMatchObject({ conflictKind: kind, conflictStatus: 'unresolved' })
      expect(before && getConflictResolutions(before)).toEqual([resolution])

      await resolveConflict(repoPath, path, resolution)

      const kept = file === 'present'
      expect(git('ls-files', '--unmerged', '--', path)).toBe('')
      expect(git('ls-files', '--stage', '--', path) !== '').toBe(kept)
      expect(existsSync(join(repoPath, path))).toBe(kept)
    }
  )

  it('refuses a file while markers from the conflict are left, but not for its own text', async () => {
    const { repoPath, git, write } = createConflictingRebaseRepo(tempPaths)
    const ownText = '<<<<<<< yours\nold\n=======\nnew\n>>>>>>> theirs\n'
    for (const branch of ['main', 'feature']) {
      git('checkout', '--quiet', branch)
      write('guide.md', `${branch}\n${ownText}${branch}\n`)
      git('add', 'guide.md')
      git('commit', '--quiet', '-m', `${branch} guide`)
    }
    expect(() => git('merge', 'main')).toThrow()

    const hunk = '<<<<<<< HEAD\nfeature\n=======\nmain\n>>>>>>> main\n'
    expect(readFileSync(join(repoPath, 'guide.md'), 'utf8')).toBe(`${hunk}${ownText}${hunk}`)

    write('guide.md', `both\n${ownText}${hunk}`)
    await expect(resolveConflict(repoPath, 'guide.md', 'mark_resolved')).rejects.toThrow(
      'guide.md still has conflict markers (lines 7, 11).'
    )
    expect(git('ls-files', '--unmerged', '--', 'guide.md')).not.toBe('')

    write('guide.md', `both\n${ownText}both\n`)
    await resolveConflict(repoPath, 'guide.md', 'mark_resolved')
    expect(git('ls-files', '--unmerged', '--', 'guide.md')).toBe('')
  })

  it('refuses UTF-16 files using working-tree-encoding while markers are left', async () => {
    const { repoPath, git, write } = createConflictingRebaseRepo(tempPaths)
    const encodeUtf16 = (text: string, encoding: 'le' | 'be', bom: boolean): Buffer => {
      const body = Buffer.from(text, 'utf16le')
      if (encoding === 'be') {
        body.swap16()
      }
      if (!bom) {
        return body
      }
      return Buffer.concat([Buffer.from(encoding === 'le' ? [0xff, 0xfe] : [0xfe, 0xff]), body])
    }
    const cases = [
      { path: 'deploy.ps1', encoding: 'le', bom: true, eol: '\r\n' },
      { path: 'deploy-be.ps1', encoding: 'be', bom: true, eol: '\r\n' },
      { path: 'deploy-nobom.le.ps1', encoding: 'le', bom: false, eol: '\r\n' },
      { path: 'deploy-nobom.be.ps1', encoding: 'be', bom: false, eol: '\n' }
    ] as const
    const script = (target: string, eol: string) =>
      `param()${eol}$target = "${target}"${eol}Write-Output $target${eol}`
    const writeScript = (entry: (typeof cases)[number], target: string) =>
      writeFileSync(
        join(repoPath, entry.path),
        encodeUtf16(script(target, entry.eol), entry.encoding, entry.bom)
      )

    const base = git('merge-base', 'main', 'feature').trim()
    git('checkout', '--quiet', '-b', 'utf16-base', base)
    write(
      '.gitattributes',
      `${[
        '*.ps1 text working-tree-encoding=UTF-16 eol=crlf -diff',
        '*.le.ps1 text working-tree-encoding=UTF-16LE eol=crlf diff',
        '*.be.ps1 text working-tree-encoding=UTF-16BE eol=lf diff'
      ].join('\n')}\n`
    )
    for (const entry of cases) {
      writeScript(entry, 'base')
    }
    git('add', '.gitattributes', ...cases.map((entry) => entry.path))
    git('commit', '--quiet', '-m', 'utf16 base')

    for (const branch of ['utf16-main', 'utf16-feature'] as const) {
      git('checkout', '--quiet', '-b', branch, 'utf16-base')
      for (const entry of cases) {
        writeScript(entry, branch)
      }
      git('add', ...cases.map((entry) => entry.path))
      git('commit', '--quiet', '-m', branch)
    }
    expect(() => git('merge', 'utf16-main')).toThrow()
    // Git smudges working-tree-encoding=UTF-16 as LE on glibc; rewrite deploy-be.ps1 with a BE BOM.
    const conflictedBe =
      'param()\r\n<<<<<<< HEAD\r\n$target = "utf16-feature"\r\n=======\r\n$target = "utf16-main"\r\n>>>>>>> utf16-main\r\nWrite-Output $target\r\n'
    writeFileSync(join(repoPath, 'deploy-be.ps1'), encodeUtf16(conflictedBe, 'be', true))

    const status = await getStatus(repoPath)
    for (const entry of cases) {
      const head = readFileSync(join(repoPath, entry.path)).subarray(0, 2)
      const expectedBom = entry.bom ? (entry.encoding === 'le' ? [0xff, 0xfe] : [0xfe, 0xff]) : null
      if (expectedBom) {
        expect([...head]).toEqual(expectedBom)
      } else {
        expect([...head]).not.toEqual([0xff, 0xfe])
        expect([...head]).not.toEqual([0xfe, 0xff])
      }
      const before = status.entries.find((item) => item.path === entry.path)
      expect(before && getConflictResolutions(before)).toEqual(['mark_resolved'])
      await expect(resolveConflict(repoPath, entry.path, 'mark_resolved')).rejects.toThrow(
        `${entry.path} still has conflict markers (lines 2, 6).`
      )
      expect(git('ls-files', '--unmerged', '--', entry.path)).not.toBe('')

      writeScript(entry, 'resolved')
      await resolveConflict(repoPath, entry.path, 'mark_resolved')
      expect(git('ls-files', '--unmerged', '--', entry.path)).toBe('')
    }
  })

  it('handles encoded file named -, legacy UTF-16 stage markers, and diffs past 10 MiB', async () => {
    const { repoPath, git, write } = createConflictingRebaseRepo(tempPaths)
    const encodeUtf16LeBom = (text: string): Buffer =>
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
    const ownText = '<<<<<<< yours\r\nold\r\n=======\r\nnew\r\n>>>>>>> theirs\r\n'
    const base = git('merge-base', 'main', 'feature').trim()

    // Legacy stage blobs created before working-tree-encoding was enabled hold raw UTF-16 bytes.
    git('checkout', '--quiet', '-b', 'legacy-base', base)
    writeFileSync(join(repoPath, 'legacy.ps1'), encodeUtf16LeBom(`base\r\n${ownText}base\r\n`))
    git('add', 'legacy.ps1')
    git('commit', '--quiet', '-m', 'legacy base')
    for (const branch of ['legacy-main', 'legacy-feature'] as const) {
      git('checkout', '--quiet', '-b', branch, 'legacy-base')
      writeFileSync(
        join(repoPath, 'legacy.ps1'),
        encodeUtf16LeBom(`${branch}\r\n${ownText}${branch}\r\n`)
      )
      git('add', 'legacy.ps1')
      git('commit', '--quiet', '-m', branch)
    }
    expect(() => git('merge', 'legacy-main')).toThrow()
    write('.gitattributes', '* text working-tree-encoding=UTF-16 eol=crlf -diff\n')
    const hunk =
      '<<<<<<< HEAD\r\nlegacy-feature\r\n=======\r\nlegacy-main\r\n>>>>>>> legacy-main\r\n'
    writeFileSync(join(repoPath, 'legacy.ps1'), encodeUtf16LeBom(`both\r\n${ownText}${hunk}`))
    await expect(resolveConflict(repoPath, 'legacy.ps1', 'mark_resolved')).rejects.toThrow(
      'legacy.ps1 still has conflict markers (lines 7, 11).'
    )
    writeFileSync(join(repoPath, 'legacy.ps1'), encodeUtf16LeBom(`both\r\n${ownText}both\r\n`))
    await resolveConflict(repoPath, 'legacy.ps1', 'mark_resolved')
    expect(git('ls-files', '--unmerged', '--', 'legacy.ps1')).toBe('')

    // A worktree file literally named `-` must not be interpreted as stdin by diff --no-index.
    const edge = createConflictingRebaseRepo(tempPaths)
    const edgeBase = edge.git('merge-base', 'main', 'feature').trim()
    edge.git('checkout', '--quiet', '-b', 'edge-base', edgeBase)
    edge.write(
      '.gitattributes',
      '- text working-tree-encoding=UTF-16 eol=crlf -diff\n*.ps1 text working-tree-encoding=UTF-16 eol=crlf -diff\n'
    )
    writeFileSync(join(edge.repoPath, '-'), encodeUtf16LeBom('param()\r\n$x = "base"\r\nend\r\n'))
    writeFileSync(join(edge.repoPath, 'large.ps1'), encodeUtf16LeBom('base\n'))
    edge.git('add', '.gitattributes', '--', '-', 'large.ps1')
    edge.git('commit', '--quiet', '-m', 'edge base')
    for (const branch of ['edge-main', 'edge-feature'] as const) {
      edge.git('checkout', '--quiet', '-b', branch, 'edge-base')
      writeFileSync(
        join(edge.repoPath, '-'),
        encodeUtf16LeBom(`param()\r\n$x = "${branch}"\r\nend\r\n`)
      )
      writeFileSync(join(edge.repoPath, 'large.ps1'), encodeUtf16LeBom(`${branch}\n`))
      edge.git('add', '--', '-', 'large.ps1')
      edge.git('commit', '--quiet', '-m', branch)
    }
    expect(() => edge.git('merge', 'edge-main')).toThrow()

    await expect(resolveConflict(edge.repoPath, '-', 'mark_resolved')).rejects.toThrow(
      '- still has conflict markers (lines 2, 6).'
    )
    expect(edge.git('ls-files', '--unmerged', '--', '-')).not.toBe('')
    writeFileSync(
      join(edge.repoPath, '-'),
      encodeUtf16LeBom('param()\r\n$x = "resolved"\r\nend\r\n')
    )
    await resolveConflict(edge.repoPath, '-', 'mark_resolved')
    expect(edge.git('ls-files', '--unmerged', '--', '-')).toBe('')

    // A large encoded file past the 10 MiB stdout buffer cap detects late markers and resolves when clean.
    const largeClean = `${'a'.repeat(1023)}\n`.repeat(11_000)
    writeFileSync(join(edge.repoPath, 'large.ps1'), encodeUtf16LeBom(`${largeClean}<<<<<<< HEAD\n`))
    await expect(resolveConflict(edge.repoPath, 'large.ps1', 'mark_resolved')).rejects.toThrow(
      'large.ps1 still has conflict markers (line 11001).'
    )
    writeFileSync(join(edge.repoPath, 'large.ps1'), encodeUtf16LeBom(largeClean))
    await resolveConflict(edge.repoPath, 'large.ps1', 'mark_resolved')
    expect(edge.git('ls-files', '--unmerged', '--', 'large.ps1')).toBe('')
  })

  it('exempts legacy UTF-32 and >10 MiB UTF-16 stage markers and scans repeated < lines linearly', async () => {
    const repo = createConflictingRebaseRepo(tempPaths)
    const encodeUtf16LeBom = (text: string): Buffer =>
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
    const encodeUtf32LeBom = (text: string): Buffer => {
      const codePoints = Array.from(text, (ch) => ch.codePointAt(0) ?? 0)
      const buf = Buffer.alloc((codePoints.length + 1) * 4)
      buf[0] = 0xff
      buf[1] = 0xfe
      codePoints.forEach((cp, idx) => buf.writeUInt32LE(cp, (idx + 1) * 4))
      return buf
    }
    const fakeRecord = (oid: string, path: string): string =>
      `u UU N... 100644 100644 100644 100644 ${oid} ${oid} ${oid} ${path}`

    // Legacy UTF-32LE BOM stage blob with intentional markers stays exempted.
    repo.write(
      '.gitattributes',
      '*.u32 text working-tree-encoding=UTF-32\n*.ps1 text working-tree-encoding=UTF-16\n'
    )
    const ownText = 'line1\n<<<<<<< doc-example\n>>>>>>> end-example\n'
    writeFileSync(join(repo.repoPath, 'doc.u32'), encodeUtf32LeBom(ownText))
    const u32Oid = repo.git('hash-object', '-w', '--no-filters', 'doc.u32').trim()
    expect(
      await findLeftoverConflictMarkers(
        repo.repoPath,
        ':(literal)doc.u32',
        'doc.u32',
        fakeRecord(u32Oid, 'doc.u32'),
        {}
      )
    ).toEqual([])

    // Legacy UTF-16LE BOM stage blob larger than 10 MiB streams cleanly without hitting maxBuffer.
    const bigStage = `${`${'x'.repeat(1023)}\n`.repeat(5_500)}<<<<<<< legacy\n>>>>>>> legacy\n`
    writeFileSync(join(repo.repoPath, 'bigstage.ps1'), encodeUtf16LeBom(bigStage))
    const bigOid = repo.git('hash-object', '-w', '--no-filters', 'bigstage.ps1').trim()
    writeFileSync(
      join(repo.repoPath, 'bigstage.ps1'),
      encodeUtf16LeBom('resolved\n<<<<<<< legacy\n>>>>>>> legacy\n')
    )
    expect(
      await findLeftoverConflictMarkers(
        repo.repoPath,
        ':(literal)bigstage.ps1',
        'bigstage.ps1',
        fakeRecord(bigOid, 'bigstage.ps1'),
        {}
      )
    ).toEqual([])

    // Long line of repeated `<` with no space is not a marker and finishes quickly.
    writeFileSync(join(repo.repoPath, 'angles.ps1'), encodeUtf16LeBom(`${'<'.repeat(2_000_000)}\n`))
    expect(
      await findLeftoverConflictMarkers(
        repo.repoPath,
        ':(literal)angles.ps1',
        'angles.ps1',
        fakeRecord(u32Oid, 'angles.ps1'),
        {}
      )
    ).toEqual([])
  })
})
