import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const OUTPUT_DIR = 'source'

// xterm relies on both decorator settings; the compiler reads them from the nearest tsconfig.
// No `target` or `lib`: if `lib` differs from the entry point's, `--aot` ignores every type here.
const TSCONFIG = {
  compilerOptions: {
    module: 'preserve',
    moduleResolution: 'bundler',
    noEmit: true,
    strict: true,
    skipLibCheck: true,
    experimentalDecorators: true,
    useDefineForClassFields: false,
    types: []
  }
}

function resolveImport(sourceRoot, importer, specifier) {
  const base = path.posix.join(path.posix.dirname(importer), specifier)
  const found = [`${base}.ts`, `${base}.d.ts`].find((file) =>
    existsSync(path.join(sourceRoot, file))
  )
  if (!found) {
    throw new Error(`Typed source: cannot resolve ${specifier} from ${importer}`)
  }
  return found
}

/** Every source file reachable from `entry`, so unused modules stay out of the patch. */
export function collectTypedSource(sourceRoot, entry) {
  const files = new Set()
  const pending = [entry]
  while (pending.length > 0) {
    const file = pending.pop()
    if (files.has(file)) {
      continue
    }
    files.add(file)
    const text = readFileSync(path.join(sourceRoot, file), 'utf8')
    for (const [, specifier] of text.matchAll(/(?:from|import)\s+'(\.[^']+)'/g)) {
      pending.push(resolveImport(sourceRoot, file, specifier))
    }
  }
  return [...files].sort()
}

// pnpm isolates packages, so the source cannot import `@xterm/xterm`; its API types ship next to it.
const API_FILES = { '@xterm/xterm': 'xterm-api', '@xterm/headless': 'headless-api' }

function rewriteApiImports(text, file) {
  return text.replace(/from '(@xterm\/[^']+)'/g, (_, name) => {
    if (!API_FILES[name]) {
      throw new Error(`Typed source: ${file} imports ${name}`)
    }
    return `from '${path.posix.relative(path.posix.dirname(file), API_FILES[name])}'`
  })
}

function unwrapModuleDeclaration(typings, packageName) {
  const opening = `declare module '${packageName}' {`
  const start = typings.indexOf(opening)
  const end = typings.lastIndexOf('}')
  if (start === -1 || end < start) {
    throw new Error(`Typed source: ${packageName} typings do not declare the module`)
  }
  return `${typings.slice(0, start)}${typings.slice(start + opening.length, end).trimEnd()}\n`
}

/** Adds the patched TypeScript to a package behind the `orca-source` condition; its default export is unchanged. */
export function addTypedSource(sourceRoot, packageDir, { implementation, typings }) {
  const packageJsonPath = path.join(packageDir, 'package.json')
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
  const write = (file, text) => {
    const target = path.join(packageDir, OUTPUT_DIR, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, text)
  }
  for (const file of collectTypedSource(sourceRoot, implementation)) {
    write(file, rewriteApiImports(readFileSync(path.join(sourceRoot, file), 'utf8'), file))
  }
  for (const [name, file] of Object.entries(API_FILES)) {
    const declaration = readFileSync(path.join(sourceRoot, typings[name]), 'utf8')
    write(`${file}.d.ts`, unwrapModuleDeclaration(declaration, name))
  }
  write('tsconfig.json', `${JSON.stringify(TSCONFIG, null, 2)}\n`)
  const api = API_FILES[packageJson.name]
  write(
    'index.ts',
    [
      `import { Terminal as TerminalImplementation } from './${implementation.replace(/\.ts$/, '')}'`,
      `import type { Terminal as TerminalApi } from './${api}'`,
      '',
      `export type * from './${api}'`,
      '// The class has private members the published API type does not.',
      'export const Terminal = TerminalImplementation as unknown as typeof TerminalApi',
      'export type Terminal = TerminalApi',
      ''
    ].join('\n')
  )
  packageJson.exports = {
    '.': {
      'orca-source': `./${OUTPUT_DIR}/index.ts`,
      types: `./${packageJson.types}`,
      default: `./${packageJson.main}`
    },
    './package.json': './package.json'
  }
  writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`)
}
