// LAB ONLY. node cut.mjs   in a checkout: empties every module the server loads on use, so the build has only what runs at start.
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const root = process.cwd(),
  roots = JSON.parse(readFileSync(join(import.meta.dirname, 'late-roots.json'), 'utf8'))
let done = 0
const empty = (file) => {
  // Packages are hard links into the store.
  rmSync(file)
  writeFileSync(file, 'module.exports = {}\n')
  done++
}
for (const file of roots) {
  // The command line in the same program needs its own files.
  if (!existsSync(file) || file.startsWith('src/cli/')) {
    console.log('left alone', file)
    continue
  }
  empty(file)
}
for (const name of ['opencc-js', '@anthropic-ai/claude-agent-sdk']) {
  const folder = realpathSync(join(root, 'node_modules', name)),
    {
      exports: e,
      module: m,
      main
    } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')),
    text = JSON.stringify([e, m, main])
  for (const file of new Set(text.match(/\.?\/?[\w./-]+\.m?js/g) ?? [])) {
    if (existsSync(join(folder, file))) {
      empty(join(folder, file))
    }
  }
}
console.log('emptied', done)
