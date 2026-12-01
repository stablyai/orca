const { createHash } = require('node:crypto')
const {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync
} = require('node:fs')
const { isAbsolute, join, relative, resolve, sep } = require('node:path')

const MAX_PLUGIN_FILES = 2_000
const MAX_PLUGIN_TOTAL_BYTES = 50 * 1024 * 1024
const sourcePluginsDir = resolve(__dirname, '../../../..', 'resources', 'plugins')

function hashLength(hash, length) {
  const framedLength = Buffer.allocUnsafe(8)
  framedLength.writeBigUInt64BE(BigInt(length))
  hash.update(framedLength)
}

function hashPackagedPluginTree(root, commonRoot) {
  const files = []
  let entriesVisited = 0
  let totalBytes = 0
  const visit = (directories, parent = '') => {
    const entries = new Map()
    for (const directory of directories) {
      for (const name of readdirSync(directory)) {
        const paths = entries.get(name) ?? []
        paths.push(join(directory, name))
        entries.set(name, paths)
      }
    }
    for (const name of [...entries.keys()].sort()) {
      if (!parent && name === '.git') {
        continue
      }
      const relativePath = parent ? `${parent}/${name}` : name
      const paths = entries.get(name)
      const stats = paths.map((path) => lstatSync(path))
      entriesVisited += 1
      if (entriesVisited > MAX_PLUGIN_FILES) {
        throw new Error(`plugin exceeds the ${MAX_PLUGIN_FILES}-entry limit`)
      }
      if (stats.some((stat) => stat.isSymbolicLink())) {
        throw new Error(`packaged plugin contains a symlink: ${relativePath}`)
      }
      if (stats.every((stat) => stat.isDirectory())) {
        visit(paths, relativePath)
      } else if (stats.length === 1 && stats[0].isFile()) {
        totalBytes += stats[0].size
        if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
          throw new Error(`plugin exceeds the ${MAX_PLUGIN_TOTAL_BYTES}-byte limit`)
        }
        files.push({ path: paths[0], relativePath, size: stats[0].size })
      } else {
        throw new Error(`packaged plugin contains an unsupported entry: ${relativePath}`)
      }
    }
  }
  visit(commonRoot ? [root, commonRoot] : [root])
  const hash = createHash('sha256').update('orca-plugin-tree-v1\0')
  for (const file of files) {
    hashLength(hash, Buffer.byteLength(file.relativePath, 'utf8'))
    hash.update(file.relativePath, 'utf8')
    hashLength(hash, file.size)
    hash.update(readFileSync(file.path))
  }
  return hash.digest('hex')
}

function readJsonFile(path, label) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(
      `[verify-packaged-plugin-resources] invalid ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

// Platform signing can rewrite a language server executable after its bundle hash was generated.
function resealSignedLanguagePlugins(launchRoot, signedPaths, commonRoot) {
  const indexPath = join(launchRoot, 'bundled-plugins.json')
  const typeScriptKey = 'stablyai.typescript-navigation'
  if (
    !signedPaths.some(
      (path) => path === `${typeScriptKey}/bin/tsc` || path === `${typeScriptKey}/bin/tsc.exe`
    )
  ) {
    return false
  }
  const index = readJsonFile(indexPath, 'bundled plugin index')
  const entry = index.plugins.find(
    (plugin) => plugin.pluginKey === typeScriptKey && plugin.path === typeScriptKey
  )
  if (!entry) {
    throw new Error(`[verify-packaged-plugin-resources] missing ${typeScriptKey} in ${indexPath}`)
  }
  entry.contentHash = hashPackagedPluginTree(
    join(launchRoot, typeScriptKey),
    commonRoot && join(commonRoot, typeScriptKey)
  )
  writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`)
  return true
}

function verifyPackagedPluginResources(resourcesDir) {
  const launchRoot = join(resourcesDir, 'plugins', 'launch')
  if (!statSync(launchRoot).isDirectory()) {
    throw new Error(`[verify-packaged-plugin-resources] missing launch directory at ${launchRoot}`)
  }
  const index = readJsonFile(join(launchRoot, 'bundled-plugins.json'), 'bundled plugin index')
  readJsonFile(join(launchRoot, 'orca-marketplace.json'), 'marketplace index')
  // An empty index is valid: a release may ship no bundled plugins.
  if (index?.version !== 1 || !Array.isArray(index.plugins)) {
    throw new Error('[verify-packaged-plugin-resources] bundled plugin index is invalid')
  }
  const resolvedRoot = resolve(launchRoot)
  for (const entry of index.plugins) {
    if (
      typeof entry?.pluginKey !== 'string' ||
      typeof entry.path !== 'string' ||
      !/^[0-9a-f]{64}$/.test(entry.contentHash)
    ) {
      throw new Error('[verify-packaged-plugin-resources] bundled plugin entry is invalid')
    }
    const pluginRoot = resolve(launchRoot, entry.path)
    const fromRoot = relative(resolvedRoot, pluginRoot)
    if (!fromRoot || fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
      throw new Error('[verify-packaged-plugin-resources] bundled plugin path escapes launch root')
    }
    const manifest = readJsonFile(join(pluginRoot, 'orca-plugin.json'), 'plugin manifest')
    if (`${manifest.publisher}.${manifest.id}` !== entry.pluginKey) {
      throw new Error(
        `[verify-packaged-plugin-resources] manifest identity does not match ${entry.pluginKey}`
      )
    }
    if (hashPackagedPluginTree(pluginRoot) !== entry.contentHash) {
      throw new Error(
        `[verify-packaged-plugin-resources] packaged bytes do not match ${entry.pluginKey}`
      )
    }
  }
  console.log(
    `[verify-packaged-plugin-resources] OK — verified ${index.plugins.length} bundled plugin(s)`
  )
}

/** Every author typing in the checkout must ship, or `orca plugin types` fails with ENOENT. */
function verifyPackagedPluginTypings(resourcesDir) {
  for (const dir of ['declarative', 'types']) {
    for (const name of readdirSync(join(sourcePluginsDir, dir))) {
      const packaged = join(resourcesDir, 'plugins', dir, name)
      if (name.endsWith('.d.ts') && !existsSync(packaged)) {
        throw new Error(`[verify-packaged-plugin-resources] missing plugin typings at ${packaged}`)
      }
    }
  }
}

module.exports = {
  hashPackagedPluginTree,
  resealSignedLanguagePlugins,
  verifyPackagedPluginResources,
  verifyPackagedPluginTypings
}
