import { readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { rolldown } from 'rolldown'
import {
  ORCAD_SERVER_CODE_FILENAMES,
  ORCAD_SERVER_ENTRY_FILENAME
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'

const CODE_NAMES = ORCAD_SERVER_CODE_FILENAMES.map((filename) => filename.replace(/\.js$/, ''))

// Roots that `await import()` reaches while the server starts; everything they need stays in the start file.
const START_MODULES = new Set(
  JSON.parse(readFileSync(join(import.meta.dirname, 'orcad-server-start-modules.json'), 'utf8'))
)
// Every client loads these at once, so a file of their own would only make the first terminal wait.
const FIRST_CLIENT_PATHS = [
  'src/main/runtime/rpc/methods/projects/repo.ts',
  'src/main/runtime/rpc/methods/workspaces/worktree.ts',
  'src/main/runtime/rpc/methods/terminal/terminal.ts',
  'src/main/runtime/repositories/',
  'src/main/runtime/terminal/',
  'src/main/runtime/workspaces/',
  'src/main/daemon/emulation/',
  'src/main/git/repositories/discovery/',
  'src/main/workspaces/catalog/',
  'src/main/workspaces/creation/',
  'src/main/repository-icons/',
  'src/main/usage/cache/',
  'src/packages/xterm/'
]
// Telemetry, and the first HTTPS request of a server that trusts the system's certificates.
const START_LIBRARY = /[\\/]node_modules[\\/](posthog-node|undici)[\\/]/
const START_FILE = 'orcad-server-start'
const CLIENT_FILE = 'orcad-server-client'
const RUNTIME_FILE = 'orcad-server-module-runtime'
// A normal session of a connected client uses none of these. What is not listed loads with the first client.
const RARE_FILES = {
  'orcad-server-agent-sdk': [/[\\/]node_modules[\\/]@anthropic-ai[\\/]/],
  'orcad-server-chinese-text': [/[\\/]node_modules[\\/]opencc-js[\\/]/],
  'orcad-server-hosts': [
    /^src\/main\/(ssh|managed-server|runtime\/environments)\//,
    /^src\/main\/orcad\/(updates|bun-linux-server)\//
  ],
  'orcad-server-extensions': [
    /^src\/main\/(automations|bots|google|imessage|lark|mcp-servers|telegram)\//,
    /^src\/main\/runtime\/integrations\/automations\//,
    /^src\/main\/runtime\/integrations\/linear\/linear-issue-description-comparison\.ts$/,
    /^src\/main\/runtime\/rpc\/methods\/(bot-rpc-methods\.ts$|bots\/google-setup\/)/,
    /^src\/main\/runtime\/rpc\/methods\/(agent-conversations|automations|connectors|google|plugins)\//,
    /^src\/shared\/comment-markdown-parse-plugins\.ts$/,
    /[\\/]node_modules[\\/](hast-util-from-html-isomorphic|remark-gfm|remark-parse|unified)[\\/]/
  ]
}

function classifyModules(context, root, fileOf) {
  const ids = [...context.getModuleIds()]
  const info = new Map(ids.map((id) => [id, context.getModuleInfo(id)]))
  const path = (id) => relative(root, id).replaceAll('\\', '/')
  const closure = (roots, skip) => {
    const found = new Set(roots)
    for (const id of found) {
      for (const next of info.get(id)?.importedIds ?? []) {
        if (!skip.has(next)) {
          found.add(next)
        }
      }
    }
    return found
  }
  const lazyRoots = [...new Set(ids.flatMap((id) => info.get(id).dynamicallyImportedIds))]
  const known = new Set(ids.map(path))
  const stale = [...START_MODULES].filter((file) => !known.has(file))
  if (stale.length > 0) {
    throw new Error(`orcad-server-start-modules.json names files the server lacks: ${stale}`)
  }
  const placed = new Set()
  const place = (name, roots) => {
    for (const id of closure(
      roots.filter((id) => !placed.has(id)),
      placed
    )) {
      placed.add(id)
      fileOf.set(id, name)
    }
  }
  place(START_FILE, [
    ...ids.filter((id) => info.get(id).isEntry),
    ...lazyRoots.filter(
      (id) =>
        START_MODULES.has(path(id)) ||
        START_LIBRARY.test(id) ||
        FIRST_CLIENT_PATHS.some((prefix) => path(id).startsWith(prefix))
    )
  ])
  const rareName = (id) =>
    Object.keys(RARE_FILES).find((name) => RARE_FILES[name].some((rule) => rule.test(path(id))))
  const late = lazyRoots.filter((id) => !placed.has(id))
  const rareRoots = Map.groupBy(late, rareName)
  place(CLIENT_FILE, rareRoots.get(undefined))
  // Code that several rare files need goes with the client, so none of them loads another.
  const uses = new Map()
  for (const name of Object.keys(RARE_FILES)) {
    for (const id of closure(
      (rareRoots.get(name) ?? []).filter((id) => !placed.has(id)),
      placed
    )) {
      uses.set(id, [...(uses.get(id) ?? []), name])
    }
  }
  for (const [id, names] of uses) {
    fileOf.set(id, names.length === 1 ? names[0] : CLIENT_FILE)
    placed.add(id)
  }
  place(CLIENT_FILE, ids)
}

/** The esbuild plugins every server bundle shares, run as one rolldown plugin. */
function adaptEsbuildPlugins(plugins) {
  const resolvers = []
  const loaders = []
  for (const plugin of plugins) {
    plugin.setup({
      onResolve: ({ filter }, resolve) => resolvers.push({ filter, resolve }),
      onLoad: ({ filter }, load) => loaders.push({ filter, load })
    })
  }
  return {
    name: 'orcad-esbuild-plugins',
    resolveId: {
      filter: { id: resolvers.map(({ filter }) => filter) },
      async handler(path) {
        const match = resolvers.find(({ filter }) => filter.test(path))
        const result = await match.resolve({ path })
        return { id: result.path, ...(result.external ? { external: true } : {}) }
      }
    },
    load: {
      filter: { id: loaders.map(({ filter }) => filter) },
      async handler(path) {
        const result = await loaders.find(({ filter }) => filter.test(path)).load({ path })
        return { code: result.contents, moduleType: 'js' }
      }
    }
  }
}

/** One module graph in a fixed set of files: a module exists once, in the file that `classifyModules` picks. */
export async function buildOrcadServerFiles({ root, entryPoint, outfile, options }) {
  const fileOf = new Map()
  const inputs = {}
  const bundle = await rolldown({
    cwd: root,
    input: { 'orcad-server': join(root, entryPoint) },
    platform: 'node',
    experimental: { onDemandWrapping: true },
    external: options.external,
    // Wrappers in parentheses make V8 compile every module at once.
    optimization: { pifeForModuleWrappers: false },
    transform: { target: options.target, define: options.define },
    plugins: [
      adaptEsbuildPlugins(options.plugins),
      {
        name: 'orcad-server-files',
        buildEnd(error) {
          if (error) {
            return
          }
          for (const id of this.getModuleIds()) {
            const { importedIds, dynamicallyImportedIds } = this.getModuleInfo(id)
            inputs[relative(root, id).replaceAll('\\', '/')] = {
              imports: [...importedIds, ...dynamicallyImportedIds].map((path) => ({ path }))
            }
          }
          classifyModules(this, root, fileOf)
        }
      }
    ],
    onwarn(warning, warn) {
      if (warning.code !== 'INEFFECTIVE_DYNAMIC_IMPORT') {
        warn(warning)
      }
    }
  })
  try {
    const { output } = await bundle.write({
      dir: dirname(outfile),
      format: 'cjs',
      minify: true,
      charset: 'ascii',
      comments: { legal: true, annotation: false, jsdoc: false },
      strictExecutionOrder: true,
      banner: options.banner.js,
      entryFileNames: '[name].js',
      // Rolldown can name a group's file after one of its modules.
      chunkFileNames: ({ name, moduleIds }) =>
        `${name === 'rolldown-runtime' ? RUNTIME_FILE : (fileOf.get(moduleIds[0]) ?? name)}.js`,
      codeSplitting: {
        groups: CODE_NAMES.filter((name) => name !== RUNTIME_FILE).map((name) => ({
          name,
          test: (id) => fileOf.get(id) === name
        }))
      }
    })
    const outputs = Object.fromEntries(
      output.map((chunk) => [
        chunk.fileName,
        {
          bytes: Buffer.byteLength(chunk.code),
          imports: chunk.imports,
          inputs: chunk.modules,
          ...(chunk.isEntry ? { entryPoint } : {})
        }
      ])
    )
    const built = Object.keys(outputs).toSorted()
    const expected = [ORCAD_SERVER_ENTRY_FILENAME, ...ORCAD_SERVER_CODE_FILENAMES].toSorted()
    if (built.join() !== expected.join()) {
      throw new Error(`The server was built as ${built}, not ${expected}`)
    }
    const moduleIds = output.flatMap((chunk) => chunk.moduleIds)
    if (new Set(moduleIds).size !== moduleIds.length) {
      throw new Error('The server has a module in two files')
    }
    const early = outputs[`${START_FILE}.js`].imports.filter(
      (file) => file in outputs && file !== `${RUNTIME_FILE}.js`
    )
    if (early.length > 0) {
      throw new Error(`${START_FILE}.js loads ${early} at start`)
    }
    return { metafile: { inputs, outputs } }
  } finally {
    await bundle.close()
  }
}
