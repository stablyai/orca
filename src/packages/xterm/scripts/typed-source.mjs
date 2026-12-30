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

const SOURCE_PATH_ALIASES = [
  ['common/', 'src/common/'],
  ['browser/', 'src/browser/']
]

function resolveAlias(specifier) {
  for (const [prefix, target] of SOURCE_PATH_ALIASES) {
    if (specifier.startsWith(prefix)) {
      return `${target}${specifier.slice(prefix.length)}`
    }
  }
  return null
}

function resolveImport(sourceRoot, importer, specifier) {
  const aliased = resolveAlias(specifier)
  const base = aliased ?? path.posix.join(path.posix.dirname(importer), specifier)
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
    for (const [, , specifier] of text.matchAll(/\b(?:from|import)\s+(['"])([^'"]+)\1/g)) {
      if (specifier.startsWith('.') || resolveAlias(specifier) !== null) {
        pending.push(resolveImport(sourceRoot, file, specifier))
      }
    }
  }
  return [...files].sort()
}

// pnpm isolates packages, so the source cannot import `@xterm/*`; its API types ship next to it.
function apiFileForPackage(packageName) {
  return `${packageName.replace(/^@xterm\//, '')}-api`
}

function relativeImport(fromFile, toPath) {
  const rel = path.posix.relative(path.posix.dirname(fromFile), toPath)
  return rel.startsWith('.') ? rel : `./${rel}`
}

function rewriteImports(text, file, apiFiles) {
  return text.replace(
    /\b(from|import)(\s+)(['"])([^'"]+)\3/g,
    (match, keyword, space, quote, specifier) => {
      if (specifier.startsWith('@xterm/')) {
        const apiFile = apiFiles[specifier]
        if (!apiFile) {
          throw new Error(`Typed source: ${file} imports ${specifier}`)
        }
        return `${keyword}${space}${quote}${relativeImport(file, apiFile)}${quote}`
      }
      const aliased = resolveAlias(specifier)
      if (aliased !== null) {
        return `${keyword}${space}${quote}${relativeImport(file, aliased)}${quote}`
      }
      return match
    }
  )
}

function unwrapModuleDeclaration(typings, packageName, apiFiles) {
  const opening = `declare module '${packageName}' {`
  const start = typings.indexOf(opening)
  const end = typings.lastIndexOf('}')
  if (start === -1 || end < start) {
    throw new Error(`Typed source: ${packageName} typings do not declare the module`)
  }
  const unwrapped = `${typings.slice(0, start)}${typings.slice(start + opening.length, end).trimEnd()}\n`
  return rewriteImports(unwrapped, `${apiFiles[packageName]}.d.ts`, apiFiles)
}

// Setting these at creation helps V8. Bun AOT got 2% slower on arm64 Linux and at most 0.5% faster on Macs.
const V8_ONLY_INITIALIZERS =
  /^(  public _(?:combined|extendedAttrs): SparseCells<.+> \| undefined) = undefined;[^\r\n]*/gm

function dropV8OnlyInitializers(text, file) {
  if (file !== 'src/common/buffer/BufferLine.ts') {
    return text
  }
  if (text.match(V8_ONLY_INITIALIZERS)?.length !== 2) {
    throw new Error(`Typed source: ${file} no longer sets _combined and _extendedAttrs`)
  }
  return text.replace(V8_ONLY_INITIALIZERS, '$1;')
}

/**
 * Writes the TypeScript that `--aot` builds import through the `orca-source` condition: Bun only
 * optimizes typed code.
 */
export function writeTypedSource(
  sourceRoot,
  outputDir,
  { packageName, exportName = 'Terminal', implementation, typings }
) {
  const apiFiles = Object.fromEntries(
    Object.keys(typings).map((name) => [name, apiFileForPackage(name)])
  )
  const write = (file, text) => {
    const target = path.join(outputDir, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, text)
  }
  for (const file of collectTypedSource(sourceRoot, implementation)) {
    const text = readFileSync(path.join(sourceRoot, file), 'utf8')
    const typed = dropV8OnlyInitializers(text, file).replaceAll('__HEADLESS_FAST_PATH__', 'true')
    write(file, rewriteImports(typed, file, apiFiles))
  }
  for (const [name, file] of Object.entries(apiFiles)) {
    const declaration = readFileSync(path.join(sourceRoot, typings[name]), 'utf8')
    write(`${file}.d.ts`, unwrapModuleDeclaration(declaration, name, apiFiles))
  }
  write('tsconfig.json', `${JSON.stringify(TSCONFIG, null, 2)}\n`)
  const api = apiFiles[packageName]
  write(
    'index.ts',
    [
      `import { ${exportName} as ${exportName}Implementation } from './${implementation.replace(/\.ts$/, '')}'`,
      `import type { ${exportName} as ${exportName}Api } from './${api}'`,
      '',
      `export type * from './${api}'`,
      '// The class has private members the published API type does not.',
      `export const ${exportName} = ${exportName}Implementation as unknown as typeof ${exportName}Api`,
      `export type ${exportName} = ${exportName}Api`,
      ''
    ].join('\n')
  )
}
