import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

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

/** Every source file reachable from `entry`, so unused modules stay out. */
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

// Setting this at creation helps V8. Bun AOT keeps typed fields in fixed slots without needing the init.
const V8_ONLY_INITIALIZERS =
  /^(  public _extendedAttrs: SparseCells<IExtendedAttrs> \| undefined) = undefined;[^\r\n]*/gm

function dropV8OnlyInitializers(text, file) {
  if (file === 'src/common/fast/FastPath.ts') {
    return text.replace('export type Int32 = number;', "export type { int32 as Int32 } from 'bun';")
  }
  if (file === 'src/common/services/OptionsService.ts') {
    const replaced = text.replace(
      'const USE_STATIC_OPTIONS = false;',
      'const USE_STATIC_OPTIONS = true;'
    )
    if (replaced === text) {
      throw new Error(`Typed source: ${file} no longer declares USE_STATIC_OPTIONS`)
    }
    return replaced
  }
  if (file !== 'src/common/buffer/BufferLine.ts') {
    return text
  }
  if (text.match(V8_ONLY_INITIALIZERS)?.length !== 1) {
    throw new Error(`Typed source: ${file} no longer sets _extendedAttrs`)
  }
  return text.replace(V8_ONLY_INITIALIZERS, '$1;')
}

function stripServiceDecorators(text) {
  return text.replace(/@I[A-Z]\w+\s+/g, '')
}

/**
 * Writes the TypeScript that `--aot` builds import through the `orca-source` condition: Bun only
 * optimizes typed code.
 */
export function writeTypedSource(sourceRoot, outputDir, { packageName, implementation, typings }) {
  const write = (file, text) => {
    const target = path.join(outputDir, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, text)
  }
  for (const file of collectTypedSource(sourceRoot, implementation)) {
    const text = readFileSync(path.join(sourceRoot, file), 'utf8')
    const typed = stripServiceDecorators(dropV8OnlyInitializers(text, file)).replaceAll(
      '__HEADLESS_FAST_PATH__',
      'true'
    )
    write(file, rewriteApiImports(typed, file))
  }
  for (const [name, file] of Object.entries(API_FILES)) {
    const declaration = readFileSync(path.join(sourceRoot, typings[name]), 'utf8')
    write(`${file}.d.ts`, unwrapModuleDeclaration(declaration, name))
  }
  write('tsconfig.json', `${JSON.stringify(TSCONFIG, null, 2)}\n`)
  const api = API_FILES[packageName]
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
}
