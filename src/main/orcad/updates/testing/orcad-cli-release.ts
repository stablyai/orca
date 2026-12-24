import { createHash } from 'node:crypto'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExtractedOrcadRelease } from '../orcad-release-archive'

export const cliCacheStates = [
  'missing',
  'empty',
  'changed',
  'stripped',
  'stripped-missing',
  'changed-with-digest',
  'invalid-json',
  'legacy-invalid-json',
  'legacy-with-digest',
  'intact',
  'legacy'
]

export async function withSplitCli(build: ExtractedOrcadRelease): Promise<ExtractedOrcadRelease> {
  const main = 'module.exports = 1'
  const cliMainSha256 = createHash('sha256').update(main).digest('hex')
  await writeFile(join(build.orcadDir, 'out/package.json'), JSON.stringify({ cliMainSha256 }))
  await writeFile(join(build.orcadDir, 'out/cli/cli-main.js'), main)
  return build
}

export async function prepareCachedCli(dir: string, state: string) {
  const main = join(dir, 'out/cli/cli-main.js')
  const sentinel = join(dir, 'out/cli/sentinel')
  const pkg = join(dir, 'out/package.json')
  const original = await readFile(pkg, 'utf8')
  await writeFile(sentinel, 'cached')
  if (state.startsWith('stripped')) {
    await writeFile(pkg, '{}')
  } else if (state.endsWith('invalid-json')) {
    await writeFile(pkg, '{')
  } else if (state.endsWith('with-digest')) {
    const changed = 'module.exports = 2'
    const cliMainSha256 = createHash('sha256').update(changed).digest('hex')
    await writeFile(main, changed)
    await writeFile(pkg, JSON.stringify({ cliMainSha256 }))
  }
  if (state.endsWith('missing')) {
    await rm(main)
  } else if (state === 'empty' || state === 'changed') {
    await writeFile(main, state === 'empty' ? '' : 'module.exports = 2')
  }
  return { main, sentinel, pkg, original }
}
