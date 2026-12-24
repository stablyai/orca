import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { readWindowsDriveConnections } from './windows-drive-connections'

// Only Windows can prove the addon reads real mappings; admin shares need elevation, which CI has.
const describeInWindowsCi =
  process.platform === 'win32' && process.env.CI ? describe : describe.skip
const SHARE = '\\\\localhost\\C$'

function run(program: string, args: string[]): void {
  execFileSync(program, args, { stdio: 'pipe', windowsHide: true })
}

describeInWindowsCi('network drive letters against the real addon', () => {
  const cleanups: (() => void)[] = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      cleanup()
    }
  })

  it('answers for this logon, whatever mapping is saved', async () => {
    const [mapped, onShare, chained, local, savedOnly] = [...'QRSTUVWXYZ'].filter(
      (letter) => !existsSync(`${letter}:\\`)
    )
    run('net', ['use', `${mapped}:`, SHARE, '/persistent:no'])
    cleanups.push(() => run('net', ['use', `${mapped}:`, '/delete', '/y']))
    for (const [letter, target] of [
      [onShare, `${SHARE}\\Windows`],
      [chained, `${mapped}:\\Windows`],
      [local, 'C:\\Windows']
    ]) {
      run('subst', [`${letter}:`, target])
      cleanups.push(() => run('subst', [`${letter}:`, '/D']))
    }

    // Out-of-date saved mappings: two this session overrides, and one it has nothing for.
    for (const letter of [mapped, local, savedOnly]) {
      const key = `HKCU\\Network\\${letter}`
      run('reg', ['add', key, '/v', 'RemotePath', '/d', '\\\\localhost\\saved', '/f'])
      cleanups.push(() => run('reg', ['delete', key, '/f']))
    }

    const connections = await readWindowsDriveConnections([
      mapped,
      onShare,
      chained,
      local,
      savedOnly,
      'C'
    ])

    expect(Object.fromEntries(connections)).toEqual({
      [mapped]: { share: SHARE },
      [onShare]: { share: `${SHARE}\\Windows` },
      [chained]: { share: `${SHARE}\\Windows` },
      [local]: 'unnamed',
      [savedOnly]: 'absent',
      C: 'unnamed'
    })
  })
})
