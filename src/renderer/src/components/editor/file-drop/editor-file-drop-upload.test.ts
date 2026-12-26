import { describe, expect, it } from 'vitest'
import { getRelativePathInsideWorktree } from '@/runtime/files/runtime-file-routing'
import { wslDistroWindowsPathAccess } from '../../../../../shared/file-access/windows-path-access'
import { splitWslHostDropPaths } from './editor-file-drop-upload'

describe('splitWslHostDropPaths', () => {
  // Uploading a file the host can read opens a copy, and edits never reach the real file.
  it('opens project files inside the WSL host distro in place and uploads the rest', () => {
    const { inPlace, upload } = splitWslHostDropPaths(
      [
        '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj\\src\\app.ts',
        'C:\\Users\\me\\shot.png',
        '\\\\wsl$\\ubuntu\\home\\me\\proj\\README.md',
        '\\\\wsl.localhost\\Ubuntu\\home\\me\\notes.md',
        '\\\\wsl.localhost\\Debian\\home\\me\\proj\\spec.md',
        '\\\\server\\share\\spec.md'
      ],
      wslDistroWindowsPathAccess('Ubuntu'),
      (hostPath) => getRelativePathInsideWorktree('/home/me/proj', hostPath) !== null
    )
    expect([...inPlace]).toEqual([
      ['/home/me/proj/src/app.ts', '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj\\src\\app.ts'],
      ['/home/me/proj/README.md', '\\\\wsl$\\ubuntu\\home\\me\\proj\\README.md']
    ])
    expect(upload).toEqual([
      'C:\\Users\\me\\shot.png',
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\notes.md',
      '\\\\wsl.localhost\\Debian\\home\\me\\proj\\spec.md',
      '\\\\server\\share\\spec.md'
    ])
  })

  it('uploads everything when the destination is not a WSL host', () => {
    const paths = ['\\\\wsl.localhost\\Ubuntu\\home\\me\\proj\\src\\app.ts']
    expect(splitWslHostDropPaths(paths, null)).toEqual({ inPlace: new Map(), upload: paths })
  })

  // A chat references a dropped file or folder anywhere, so its agent reads the real one.
  it('keeps every path the distro holds when nothing limits it', () => {
    const { inPlace, upload } = splitWslHostDropPaths(
      [
        '\\\\wsl.localhost\\Ubuntu\\home\\me\\notes.md',
        '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj\\src',
        'C:\\Users\\me\\spec.md'
      ],
      wslDistroWindowsPathAccess('Ubuntu')
    )
    expect([...inPlace.keys()]).toEqual(['/home/me/notes.md', '/home/me/proj/src'])
    expect(upload).toEqual(['C:\\Users\\me\\spec.md'])
  })
})
