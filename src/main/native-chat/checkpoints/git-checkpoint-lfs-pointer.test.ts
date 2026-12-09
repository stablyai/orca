import { describe, expect, it } from 'vitest'
import { isGitLfsPointer, parseCatFileBatchPointers } from './git-checkpoint-lfs-pointer'

describe('git-checkpoint LFS pointer decoding', () => {
  it('matches git-lfs pointer decoding semantics and parses binary cat-file --batch framing', () => {
    const validSha = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    const validCases = [
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\n\n`,
      `\nversion https://git-lfs.github.com/spec/v1\n\noid sha256:${validSha}\nsize 42 \n`,
      `version https://git-lfs.github.com/spec/v1\r\next-0-Foo_bar sha256:${validSha}\r\noid sha256:${validSha}\r\nsize 042\r\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\next-0-foo.bar-baz sha256:${validSha}\nsize +42\n`,
      `version https://hawser.github.com/spec/v1\noid sha256:${validSha}\nsize +0\n`,
      `version http://git-media.io/v/2\noid sha256:${validSha}\nsize -0\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 9223372036854775807\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\n${' '.repeat(1000)}`
    ]
    for (const raw of validCases) {
      expect(isGitLfsPointer(Buffer.from(raw, 'utf8'))).toBe(true)
    }

    const invalidCases = [
      '',
      'version https://git-lfs.github.com/spec/v1\n',
      `version http://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\n`,
      `\uFEFFversion https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\n`,
      `version https://git-lfs.github.com/spec/v1\n   \noid sha256:${validSha}\nsize 42\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha.toUpperCase()}\nsize 1\n`,
      `version https://git-lfs.github.com/spec/v1\nsize 42\noid sha256:${validSha}\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 42\next-0-foo sha256:${validSha}\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize -1\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 9223372036854775808\n`,
      `version https://git-lfs.github.com/spec/v1\noid sha256:${validSha}\nsize 10\nprose extra line\n`,
      `version https://git-lfs.github.com/spec/v1\next-0-${'a'.repeat(900)} sha256:${validSha}\noid sha256:${validSha}\nsize 1\n`
    ]
    for (const raw of invalidCases) {
      expect(isGitLfsPointer(Buffer.from(raw, 'utf8'))).toBe(false)
    }
    expect(
      isGitLfsPointer(Buffer.concat([Buffer.from(validCases[0]!, 'utf8'), Buffer.from('\0')]))
    ).toBe(false)

    // Binary framing: non-UTF8 blob containing embedded newlines alongside a valid pointer blob (both SHA-1 and SHA-256 OIDs)
    const oid1 = 'a'.repeat(40)
    const oid2 = 'b'.repeat(64)
    const binaryBlob = Buffer.from([0xff, 0x0a, 0x00, 0xfe, 0x0d, 0x0a, 0x80])
    const pointerBuf = Buffer.from(validCases[3]!, 'utf8')
    const batchStdout = Buffer.concat([
      Buffer.from(`${oid1} blob ${binaryBlob.length}\n`, 'utf8'),
      binaryBlob,
      Buffer.from('\n', 'utf8'),
      Buffer.from(`${oid2} blob ${pointerBuf.length}\n`, 'utf8'),
      pointerBuf,
      Buffer.from('\n', 'utf8')
    ])
    const found = new Set<string>()
    parseCatFileBatchPointers(batchStdout, [oid1, oid2], found)
    expect([...found]).toEqual([oid2])

    // Fail-closed on missing object / trailing bytes
    expect(() =>
      parseCatFileBatchPointers(Buffer.from(`${oid1} missing\n`, 'utf8'), [oid1], new Set())
    ).toThrow(/Unexpected git cat-file --batch header/)
    expect(() =>
      parseCatFileBatchPointers(
        Buffer.concat([batchStdout, Buffer.from('extra', 'utf8')]),
        [oid1, oid2],
        new Set()
      )
    ).toThrow(/Unexpected trailing bytes/)
  })
})
