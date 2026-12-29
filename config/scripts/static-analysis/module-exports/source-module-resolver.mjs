import path from 'node:path'

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
const TYPESCRIPT_SPELLINGS = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts']
}

function aliasBase(importer, prefix) {
  switch (prefix) {
    case '@/':
      return importer.startsWith('mobile/') ? 'mobile/src' : 'src/renderer/src'
    case '@renderer/':
      return 'src/renderer/src'
    case '#shared/':
      return 'src/shared'
    case '@orca/test-mobile/':
      return 'mobile/src'
    default:
      return 'src'
  }
}

const ALIAS = /^(@\/|@renderer\/|#shared\/|@orca\/test-mobile\/|@orca\/test-host\/)(.+)$/

/**
 * Repo-relative source file behind an import, or null for a package, an asset or a missing file.
 * `manifests` maps each tracked package.json to its text.
 */
export function createSourceModuleResolver(files, manifests) {
  const packages = new Map()
  for (const [file, text] of manifests) {
    const { name, main, exports } = JSON.parse(text)
    if (name && file !== 'package.json') {
      packages.set(name, { directory: path.posix.dirname(file), main, exports })
    }
  }
  const asFile = (target) => {
    if (files.has(target)) {
      return target
    }
    const extension = path.posix.extname(target)
    const spellings = TYPESCRIPT_SPELLINGS[extension]
    if (spellings) {
      const stem = target.slice(0, -extension.length)
      for (const ext of spellings) {
        if (files.has(stem + ext)) {
          return stem + ext
        }
      }
    }
    for (const base of [target, `${target}/index`]) {
      for (const ext of EXTENSIONS) {
        if (files.has(base + ext)) {
          return base + ext
        }
      }
    }
    return null
  }
  const resolved = new Map()
  const resolveFile = (target) => {
    if (!resolved.has(target)) {
      resolved.set(target, asFile(target))
    }
    return resolved.get(target)
  }
  const asPackageFile = (specifier) => {
    const [scope, name, ...rest] = specifier.split('/')
    const found = packages.get(`${scope}/${name}`)
    if (!found) {
      return null
    }
    const subpath = rest.length > 0 ? `./${rest.join('/')}` : '.'
    const entry = found.exports?.[subpath]
    const declared = typeof entry === 'string' ? entry : (entry?.['orca-source'] ?? entry?.default)
    const target = declared ?? (subpath === '.' ? (found.main ?? 'index.js') : subpath)
    return resolveFile(path.posix.join(found.directory, target.replace(/^(?:\.\/)?dist\//, 'src/')))
  }
  return (importer, request) => {
    const specifier = request.replace(/\?.*$/, '')
    if (specifier.startsWith('.')) {
      return resolveFile(path.posix.join(path.posix.dirname(importer), specifier))
    }
    const alias = ALIAS.exec(specifier)
    if (alias) {
      return resolveFile(`${aliasBase(importer, alias[1])}/${alias[2]}`)
    }
    return specifier.startsWith('@') ? asPackageFile(specifier) : resolveFile(specifier)
  }
}
