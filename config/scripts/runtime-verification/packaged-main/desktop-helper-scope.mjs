import { existsSync, readFileSync } from 'node:fs'
import { MAIN_BUILD_ENTRY_POINTS } from '../../../build-plugins/main-build-entry-points.ts'
import { collectNodeServerInputs } from '../../node-server/qualification/node-server-change-scope.mjs'

const changes = readFileSync(process.argv[2], 'utf8').split('\0').filter(Boolean)
// Only skip unrelated source edits. Deletions and build inputs can change resolution.
if (
  changes.length &&
  changes.every(
    (file) =>
      file.startsWith('src/') &&
      existsSync(file) &&
      !file.startsWith('src/packages/') &&
      !file.startsWith('src/cli/')
  )
) {
  const inputs = await collectNodeServerInputs({
    entryPoints: [
      ...Object.values(MAIN_BUILD_ENTRY_POINTS),
      'src/cli/index.ts',
      'electron.vite.config.ts'
    ],
    external: ['*?asset', '*?asset&asarUnpack']
  })
  if (changes.every((file) => !inputs.has(file))) {
    process.stdout.write('skip')
  }
}
