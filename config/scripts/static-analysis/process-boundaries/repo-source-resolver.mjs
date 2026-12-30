import { readdirSync, readFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import path from 'node:path'
import { createWorkspaceSourceResolver } from '../../workspace/source-exports/workspace-source-exports.mjs'

// esbuild's default resolveExtensions, then its TypeScript spellings of a JavaScript extension.
const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.css', '.json']
const TYPESCRIPT_SPELLINGS = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.ts', '.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts']
}
const BUILTINS = new Set(builtinModules)

// Each graph sees one directory inventory. Keep importer-specific checks outside this cache.
function cacheResolutions(lookup) {
  const answers = new Map()
  return (target) => {
    if (!answers.has(target)) {
      answers.set(target, lookup(target))
    }
    return answers.get(target)
  }
}

/**
 * Resolves the specifiers that need no config lookup, the way esbuild does: a repo-relative path, or null for a
 * package. Undefined means "not sure" (missing file, tsconfig alias, nested package): ask esbuild.
 */
export function createRepoSourceResolver(root) {
  const workspace = createWorkspaceSourceResolver(root)
  let manifest = {}
  try {
    manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  } catch {
    // Fixtures have no manifest; esbuild then resolves their packages.
  }
  const packages = new Set(
    ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap(
      (field) => Object.keys(manifest[field] ?? {})
    )
  )
  const packageImports = Object.entries(manifest.imports ?? {})
  const sharedImports =
    packageImports.length === 1 &&
    typeof packageImports[0][1] === 'string' &&
    /^#[^*]+\/\*$/.test(packageImports[0][0]) &&
    /^\.\/[^*]+\/\*\.tsx?$/.test(packageImports[0][1])
      ? { prefix: packageImports[0][0].slice(0, -1), target: packageImports[0][1].slice(2) }
      : null

  const directories = new Map()
  const remember = (directory, entries) => {
    const kinds = new Map(
      entries.map((entry) => [
        entry.name,
        entry.isFile() ? 'file' : entry.isDirectory() ? 'dir' : 'other'
      ])
    )
    directories.set(directory, kinds)
    return kinds
  }
  const entriesOf = (directory) => {
    const known = directories.get(directory)
    if (known) {
      return known
    }
    try {
      return remember(directory, readdirSync(path.join(root, directory), { withFileTypes: true }))
    } catch {
      // Missing directory: nothing resolves inside it.
      return remember(directory, [])
    }
  }
  const tsconfig = entriesOf('.').has('tsconfig.json')
    ? readFileSync(path.join(root, 'tsconfig.json'), 'utf8')
    : ''
  // Options that make esbuild keep unused imports, which Bun's scan drops, or resolve bare names to files.
  const needsEsbuild =
    /verbatimModuleSyntax|preserveValueImports|importsNotUsedAsValues|"baseUrl"|"extends"/.test(
      tsconfig
    )
  const nested = new Map([['.', needsEsbuild]])
  const hasOwnConfig = (directory) => {
    if (!nested.has(directory)) {
      nested.set(
        directory,
        directory.startsWith('..') ||
          entriesOf(directory).has('package.json') ||
          entriesOf(directory).has('tsconfig.json') ||
          hasOwnConfig(path.posix.dirname(directory))
      )
    }
    return nested.get(directory)
  }

  const resolvePath = cacheResolutions((target) => {
    if (target.startsWith('..')) {
      return undefined
    }
    const directory = path.posix.dirname(target)
    const base = path.posix.basename(target)
    const entries = entriesOf(directory)
    const inDirectory = (name) => (directory === '.' ? name : `${directory}/${name}`)
    const extension = path.posix.extname(base)
    const spellings = [
      base,
      ...EXTENSIONS.map((ext) => base + ext),
      ...(TYPESCRIPT_SPELLINGS[extension] ?? []).map(
        (ext) => base.slice(0, -extension.length) + ext
      )
    ]
    for (const name of spellings) {
      const kind = entries.get(name)
      if (kind === 'other') {
        return undefined
      }
      if (kind === 'file') {
        return inDirectory(name)
      }
    }
    if (entries.get(base) !== 'dir') {
      return undefined
    }
    const children = entriesOf(target)
    const index = EXTENSIONS.map((ext) => `index${ext}`).find((name) => children.has(name))
    return !children.has('package.json') && index && children.get(index) === 'file'
      ? `${target}/${index}`
      : undefined
  })

  const resolveShared = cacheResolutions((specifier) => {
    const name = specifier.slice(sharedImports.prefix.length)
    if (
      name.split('/').some((segment) => ['', '.', '..', 'node_modules'].includes(segment)) ||
      /[\\%?#]/.test(name)
    ) {
      return undefined
    }
    const target = sharedImports.target.replace('*', () => name)
    return entriesOf(path.posix.dirname(target)).get(path.posix.basename(target)) === 'file'
      ? target
      : undefined
  })

  const resolvePackage = cacheResolutions((specifier) => {
    if (!specifier.startsWith('@orca/')) {
      const name = specifier
        .split('/')
        .slice(0, specifier.startsWith('@') ? 2 : 1)
        .join('/')
      const isPackage =
        specifier.startsWith('node:') || BUILTINS.has(specifier) || packages.has(name)
      // A tsconfig `paths` key can point a package name at a file.
      return isPackage && !tsconfig.includes(`"${name}`) ? null : undefined
    }
    try {
      return workspace.resolve(specifier)?.file ?? null
    } catch {
      return undefined
    }
  })

  /** Lists `files`' directories with overlapping reads; without it each is read when first needed. */
  async function preload(files) {
    await Promise.all(
      [...new Set(files.map((file) => path.posix.dirname(file)))].map(async (directory) => {
        try {
          remember(directory, await readdir(path.join(root, directory), { withFileTypes: true }))
        } catch {
          // Read again, and answered as missing, when something resolves here.
        }
      })
    )
  }

  function resolve(importer, specifier) {
    // Same filter as the external-native-addons esbuild plugin: addons and `?asset` style imports.
    if (/\.node$|\?[\w&]+$/.test(specifier)) {
      return null
    }
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      return specifier.endsWith('/') || specifier.endsWith('/.') || specifier.endsWith('/..')
        ? undefined
        : resolvePath(path.posix.join(path.posix.dirname(importer), specifier))
    }
    if (sharedImports && specifier.startsWith(sharedImports.prefix)) {
      return hasOwnConfig(path.posix.dirname(importer)) ? undefined : resolveShared(specifier)
    }
    if (!/^[@\w]/.test(specifier)) {
      return undefined
    }
    return resolvePackage(specifier)
  }

  /** False for a file under another package.json or tsconfig.json, whose settings only esbuild reads. */
  const usesRootConfig = (file) => !hasOwnConfig(path.posix.dirname(file))

  return { preload, resolve, usesRootConfig }
}
