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
    const stem = target.slice(0, target.length - extension.length)
    const candidates = [
      ...(TYPESCRIPT_SPELLINGS[extension] ?? []).map((ext) => stem + ext),
      ...EXTENSIONS.map((ext) => target + ext),
      ...EXTENSIONS.map((ext) => `${target}/index${ext}`)
    ]
    return candidates.find((candidate) => files.has(candidate)) ?? null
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
    return asFile(path.posix.join(found.directory, target.replace(/^(?:\.\/)?dist\//, 'src/')))
  }
  return (importer, request) => {
    const specifier = request.replace(/\?.*$/, '')
    if (specifier.startsWith('.')) {
      return asFile(path.posix.join(path.posix.dirname(importer), specifier))
    }
    const alias = ALIAS.exec(specifier)
    if (alias) {
      return asFile(`${aliasBase(importer, alias[1])}/${alias[2]}`)
    }
    return specifier.startsWith('@') ? asPackageFile(specifier) : asFile(specifier)
  }
}
