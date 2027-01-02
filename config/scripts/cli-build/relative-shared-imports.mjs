import { globSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const SHARED_LOAD = /\b(require(?:\.resolve)?|import)\((["'])#shared\/([^"']+)\2\)/g

// Packaging follows and ships relative loads only, and out/ has no `imports` map.
export function relativizeSharedImports(outDir) {
  for (const file of globSync('{cli,main,shared}/**/*.js', { cwd: outDir })) {
    const target = path.join(outDir, file)
    const contents = readFileSync(target, 'utf8')
    if (!contents.includes('#shared/')) {
      continue
    }
    const toShared =
      path.posix.relative(path.posix.dirname(file.replaceAll('\\', '/')), 'shared') || '.'
    const rewritten = contents.replace(SHARED_LOAD, (_match, load, quote, module) => {
      // Node's import() needs the extension that require() and require.resolve() fill in.
      const extension = load === 'import' ? '.js' : ''
      return `${load}(${quote}${toShared}/${module}${extension}${quote})`
    })
    if (rewritten.includes('#shared/')) {
      throw new Error(`${target} still loads #shared/, which does not resolve from ${outDir}.`)
    }
    writeFileSync(target, rewritten)
  }
}
