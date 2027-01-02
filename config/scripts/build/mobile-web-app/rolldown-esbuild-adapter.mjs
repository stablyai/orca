// Runs the page's esbuild options and plugins on Rolldown and returns esbuild's result shape.
// Render checks and module censuses still run those same plugins on esbuild, so they stay in its API.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { decode, encode } from '@jridgewell/sourcemap-codec'
import { rolldown } from 'rolldown'

const VIRTUAL_ID = /^([a-z][\w-]+):(.*)$/s
const INLINE_MAP = /\n\/\/# sourceMappingURL=data:application\/json;base64,([\w+/=]+)\s*$/
const RELATIVE_IMPORT = /(\bfrom |\bimport |\bimport\()"(\.{1,2}\/[^"]+)"/g
// Released phones refuse a page of more than 256 files, so a tiny image travels inside the script that shows it.
const INLINE_IMAGE_TYPES = { '.png': 'image/png', '.webp': 'image/webp' }
const INLINE_IMAGE_MAX_BYTES = 2 * 1024
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function splitId(id) {
  const virtual = VIRTUAL_ID.exec(id ?? '')
  return virtual
    ? { namespace: virtual[1], path: virtual[2] }
    : { namespace: 'file', path: id ?? '' }
}

const joinId = (path, namespace) =>
  namespace && namespace !== 'file' ? `${namespace}:${path}` : path

function throwErrors(plugin, errors) {
  if (errors?.length > 0) {
    throw new Error(`${plugin}: ${errors.map(({ text }) => text).join('; ')}`)
  }
}

async function pluginFromEsbuild(options, modules, aboveRoutes, lazyRouteModule) {
  const initialOptions = { ...options }
  const resolvers = []
  const loaders = []
  const packageJsonPaths = new Map()
  let context
  for (const plugin of options.plugins ?? []) {
    await plugin.setup({
      initialOptions,
      onResolve: (match, callback) => resolvers.push({ ...match, callback, plugin: plugin.name }),
      onLoad: (match, callback) => loaders.push({ ...match, callback, plugin: plugin.name }),
      async resolve(path, { kind, importer, resolveDir, pluginData }) {
        // A synthetic importer stands in when the caller resolves from another directory.
        const from =
          importer && (!resolveDir || dirname(importer) === resolveDir)
            ? importer
            : join(resolveDir ?? options.absWorkingDir, '__resolve__.js')
        // Plugins run here, not through Rolldown: its nested resolve loses `custom` data.
        const found =
          (await runResolvers(path, from, kind, pluginData)) ??
          (await context.resolve(path, from, {
            kind: kind === 'require-call' ? kind : 'import-statement',
            skipSelf: true
          }))
        if (!found) {
          return { path: '', errors: [{ text: `could not resolve ${path}` }] }
        }
        if (found.packageJsonPath) {
          packageJsonPaths.set(found.id, found.packageJsonPath)
        }
        return { ...splitId(found.id), sideEffects: found.moduleSideEffects, errors: [] }
      }
    })
  }

  async function runResolvers(source, importer, kind, pluginData) {
    const from = splitId(importer)
    for (const { filter, namespace, callback, plugin } of resolvers) {
      if ((namespace && namespace !== from.namespace) || !filter.test(source)) {
        continue
      }
      const result = await callback({
        path: source,
        importer: from.path,
        namespace: from.namespace,
        resolveDir: dirname(from.path),
        kind,
        pluginData
      })
      throwErrors(plugin, result?.errors)
      if (result?.path) {
        const id = joinId(result.path, result.namespace)
        return {
          id,
          packageJsonPath: packageJsonPaths.get(id),
          ...(result.external ? { external: true } : {}),
          ...(result.sideEffects === undefined ? {} : { moduleSideEffects: result.sideEffects })
        }
      }
    }
    return null
  }

  const assetExtensions = Object.entries(options.loader ?? {})
    .filter(([, loader]) => loader === 'file')
    .map(([extension]) => extension)
  const assetFilter = new RegExp(`(?:${assetExtensions.map(escapeRegExp).join('|') || '(?!)'})$`)

  const plugin = {
    name: 'esbuild-plugins',
    resolveId: {
      filter: { id: resolvers.map(({ filter }) => filter) },
      handler(source, importer, extra) {
        context = this
        return runResolvers(source, importer, extra.kind)
      }
    },
    load: {
      filter: {
        id: [
          assetFilter,
          ...loaders.map(({ filter, namespace }) =>
            namespace ? new RegExp(`^${escapeRegExp(namespace)}:`) : filter
          )
        ]
      },
      async handler(id) {
        context = this
        const { namespace, path } = splitId(id)
        for (const loader of loaders) {
          if ((loader.namespace ?? 'file') !== namespace || !loader.filter.test(path)) {
            continue
          }
          const result = await loader.callback({ path, namespace })
          throwErrors(loader.plugin, result?.errors)
          if (!result) {
            continue
          }
          const map = INLINE_MAP.exec(result.contents)
          let code = map ? result.contents.slice(0, map.index) : result.contents
          if (result.resolveDir && (namespace !== 'file' || result.resolveDir !== dirname(path))) {
            code = code.replace(
              RELATIVE_IMPORT,
              (_, head, specifier) =>
                `${head}${JSON.stringify(resolve(result.resolveDir, specifier))}`
            )
          }
          return {
            code,
            moduleType: result.loader === 'js' ? (options.loader?.['.js'] ?? 'js') : result.loader,
            ...(map ? { map: JSON.parse(Buffer.from(map[1], 'base64').toString('utf8')) } : {})
          }
        }
        if (namespace === 'file' && assetFilter.test(path)) {
          const source = await readFile(path)
          const inlineType = INLINE_IMAGE_TYPES[extname(path)]
          if (inlineType && source.length <= INLINE_IMAGE_MAX_BYTES) {
            return {
              code: `module.exports = ${JSON.stringify(`data:${inlineType};base64,${source.toString('base64')}`)}`,
              moduleType: 'js',
              moduleSideEffects: false
            }
          }
          const hash = createHash('sha256').update(source).digest('hex').slice(0, 16)
          const fileName = `${hash}${extname(path)}`
          this.emitFile({ type: 'asset', fileName, source })
          // esbuild's file loader is CommonJS: `require('./a.png')` is the URL itself.
          return {
            code: `module.exports = ${JSON.stringify(`${options.publicPath}/${fileName}`)}`,
            moduleType: 'js',
            moduleSideEffects: false
          }
        }
        return null
      }
    },
    buildEnd() {
      for (const id of this.getModuleIds()) {
        modules.set(id, this.getModuleInfo(id)?.inputFormat)
        if (lazyRouteModule?.test(id)) {
          aboveRoutes.add(id)
        }
      }
      for (const id of aboveRoutes) {
        for (const importer of this.getModuleInfo(id).importers) {
          aboveRoutes.add(importer)
        }
      }
    }
  }
  return { plugin, initialOptions }
}

/** Points `./chunk.js` specifiers at publicPath, moving the map's columns with them. */
function withPublicPath(chunk, publicPath) {
  const siblings = [...new Set([...chunk.imports, ...chunk.dynamicImports])]
  if (siblings.length === 0) {
    return { code: chunk.code, map: chunk.map }
  }
  const specifier = new RegExp(`(["'\`])\\./(${siblings.map(escapeRegExp).join('|')})\\1`, 'g')
  const growth = publicPath.length - 1
  const edits = new Map()
  let line = 0
  let lineStart = 0
  const code = chunk.code.replace(specifier, (match, quote, name, offset) => {
    for (let at = chunk.code.indexOf('\n', lineStart); at !== -1 && at < offset;) {
      line += 1
      lineStart = at + 1
      at = chunk.code.indexOf('\n', lineStart)
    }
    edits.set(line, [...(edits.get(line) ?? []), offset - lineStart])
    return `${quote}${publicPath}/${name}${quote}`
  })
  if (!chunk.map) {
    return { code, map: null }
  }
  const mappings = decode(chunk.map.mappings)
  for (const [lineIndex, columns] of edits) {
    let passed = 0
    for (const segment of mappings[lineIndex] ?? []) {
      while (passed < columns.length && columns[passed] < segment[0]) {
        passed += 1
      }
      segment[0] += passed * growth
    }
  }
  const { version, sources, names } = chunk.map
  return { code, map: { version, sources, names, mappings: encode(mappings) } }
}

function esbuildResult(options, output, modules) {
  const cwd = options.absWorkingDir
  const inputKey = (id) => (VIRTUAL_ID.test(id) ? id : relative(cwd, id).replaceAll('\\', '/'))
  const isSource = (id) => !id.startsWith('\0')
  const outputPath = (fileName) => `${options.outdir}/${fileName}`
  const assets = output.filter(
    ({ type, fileName }) => type === 'asset' && !fileName.endsWith('.map')
  )
  const outputs = {}
  const outputFiles = []
  const emit = (fileName, contents) => {
    outputFiles.push({
      path: join(cwd, options.outdir, fileName),
      contents,
      text: contents.toString('utf8')
    })
  }
  for (const asset of assets) {
    const contents = Buffer.from(asset.source)
    emit(asset.fileName, contents)
    outputs[outputPath(asset.fileName)] = {
      bytes: contents.length,
      imports: [],
      exports: [],
      inputs: {}
    }
  }
  for (const chunk of output.filter(({ type }) => type === 'chunk')) {
    const { code, map } = withPublicPath(chunk, options.publicPath)
    // Rolldown's minifier drops the newline after its own banner, and the pipeline removes whole lines.
    const banner = options.banner?.js ? `${options.banner.js}\n` : ''
    if (map && banner) {
      map.mappings = `;${map.mappings}`
    }
    const contents = Buffer.from(banner + code, 'utf8')
    emit(chunk.fileName, contents)
    if (map) {
      emit(`${chunk.fileName}.map`, Buffer.from(JSON.stringify(map), 'utf8'))
    }
    const entryId = chunk.isEntry || chunk.isDynamicEntry ? chunk.facadeModuleId : null
    outputs[outputPath(chunk.fileName)] = {
      bytes: contents.length,
      imports: [
        ...chunk.imports.map((name) => ({ path: outputPath(name), kind: 'import-statement' })),
        ...chunk.dynamicImports.map((name) => ({ path: outputPath(name), kind: 'dynamic-import' })),
        ...assets
          .filter(({ fileName }) => code.includes(`${options.publicPath}/${fileName}`))
          .map(({ fileName }) => ({ path: outputPath(fileName), kind: 'file-loader' }))
      ],
      exports: chunk.exports,
      ...(entryId ? { entryPoint: inputKey(entryId) } : {}),
      inputs: Object.fromEntries(
        Object.entries(chunk.modules)
          .filter(([id]) => isSource(id))
          .map(([id, { renderedLength }]) => [inputKey(id), { bytesInOutput: renderedLength }])
      )
    }
  }
  const inputs = Object.fromEntries(
    [...modules]
      .filter(([id]) => isSource(id))
      .map(([id, format]) => [inputKey(id), { format: format === 'es' ? 'esm' : format }])
  )
  return { errors: [], warnings: [], outputFiles, metafile: { inputs, outputs } }
}

/**
 * `moduleGroups`: modules (real paths) to keep in one chunk each; `lazyRouteModule`: matches the module that
 * lazily imports the routes; `evalModules`: matches boot modules to keep in a chunk of their own.
 */
export async function build(options, { moduleGroups = [], lazyRouteModule, evalModules } = {}) {
  const groupOf = new Map(
    moduleGroups.flatMap((group, index) => group.map((id) => [id, `group-${index}`]))
  )
  const modules = new Map()
  const aboveRoutes = new Set()
  const { plugin, initialOptions } = await pluginFromEsbuild(
    options,
    modules,
    aboveRoutes,
    lazyRouteModule
  )
  const build = await rolldown({
    cwd: options.absWorkingDir,
    input: { [options.entryNames]: options.entryPoints[0] },
    platform: 'browser',
    logLevel: 'warn',
    // Rolldown only warns and leaves a `require` that throws on the phone; it skips ones inside a try.
    onLog(_level, log) {
      if (log.code === 'UNRESOLVED_IMPORT') {
        throw new Error(log.message)
      }
    },
    // Off: it folds shared modules into the entry, so chunks import it back and form cycles.
    experimental: { chunkOptimization: false },
    plugins: [plugin],
    moduleTypes: Object.fromEntries(
      Object.entries(options.loader ?? {}).filter(([, loader]) => loader !== 'file')
    ),
    resolve: {
      alias: initialOptions.alias,
      extensions: options.resolveExtensions,
      mainFields: options.mainFields,
      modules: ['node_modules', ...(options.nodePaths ?? [])]
    },
    transform: {
      define: options.define,
      target: options.target,
      jsx: { runtime: 'automatic', development: false }
    }
  })
  try {
    const { output } = await build.generate({
      dir: join(options.absWorkingDir, options.outdir),
      format: 'esm',
      minify: true,
      comments: false,
      sourcemap: options.sourcemap ? 'hidden' : false,
      entryFileNames: '[name].js',
      chunkFileNames: '[hash].js',
      codeSplitting: {
        includeDependenciesRecursively: false,
        groups: [
          ...(evalModules ? [{ name: 'eval', test: evalModules, priority: 3 }] : []),
          {
            name: 'boot',
            tags: ['$initial'],
            // Routes import boot modules, so whatever leads to the routes stays in the entry.
            test: (id) => !aboveRoutes.has(id),
            priority: 2
          },
          { name: (id) => groupOf.get(id) ?? null, priority: 1 }
        ]
      }
    })
    return esbuildResult(options, output, modules)
  } finally {
    await build.close()
  }
}
