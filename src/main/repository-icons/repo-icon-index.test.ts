import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { detectIndexedRepoIcon } from './repo-icon-index'
import { removeTree } from '../../shared/file-write/windows-transient-lock-removal'

it('only repairs an icon with the exact bytes of a regular file in the Git index', async ({
  onTestFinished
}) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'repo-icon-index-')))
  onTestFinished(() => removeTree(root))
  const assets = join(root, 'public')
  const logo = join(assets, 'logo.png')
  const image = Buffer.from('89504e470d0a1a0a00000000', 'hex')
  mkdirSync(assets)
  writeFileSync(logo, image)
  await gitExecFileAsync(['init', '-q'], { cwd: root })
  expect(await detectIndexedRepoIcon(root)).toBeNull()
  await gitExecFileAsync(['add', '--', 'public/logo.png'], { cwd: root })
  expect(await detectIndexedRepoIcon(root)).toMatchObject({
    src: 'data:image/png;base64,iVBORw0KGgoAAAAA'
  })
  writeFileSync(logo, Buffer.from('89504e470d0a1a0a000000ff', 'hex'))
  expect(await detectIndexedRepoIcon(root)).toBeNull()
  writeFileSync(logo, image)
  const linked = join(root, 'linked')
  renameSync(assets, linked)
  symlinkSync(linked, assets, process.platform === 'win32' ? 'junction' : 'dir')
  expect(await detectIndexedRepoIcon(root)).toBeNull()
})
