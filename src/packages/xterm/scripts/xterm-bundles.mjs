const NODE_MODULES = ['fs', 'path', 'stream', 'util']
const ADDONS = [
  { name: 'fit', entry: 'FitAddon' },
  { name: 'image', entry: 'ImageAddon', aliases: ['common', 'browser', 'vs'] },
  {
    name: 'ligatures',
    entry: 'LigaturesAddon',
    platform: 'node',
    webpack: {
      externals: Object.fromEntries(NODE_MODULES.map((name) => [name, `commonjs ${name}`])),
      fallback: Object.fromEntries([...NODE_MODULES, 'os'].map((name) => [name, false]))
    }
  },
  { name: 'search', entry: 'SearchAddon', aliases: ['common', 'vs'] },
  { name: 'serialize', entry: 'SerializeAddon', aliases: ['common', 'browser'] },
  { name: 'unicode11', entry: 'Unicode11Addon', aliases: ['common', 'vs'] },
  { name: 'web-links', entry: 'WebLinksAddon' },
  { name: 'webgl', entry: 'WebglAddon', aliases: ['common', 'browser', 'vs'] }
]

const es2021Addons = ADDONS.map(({ name }) => name).filter(
  (name) => name !== 'image' && name !== 'ligatures'
)

/**
 * Three source trees, because the shipped bundles never agreed on `src/common`. Each `patch` holds
 * back edits the other bundles have not taken; delete it to let them share one core.
 */
export const VARIANTS = [
  {
    name: 'desktop',
    patch: null,
    // Upstream only stamps this package at publish time.
    stampVersion: true,
    compile: [{ target: 'es2021', emit: ['src/browser', 'src/common'] }],
    bundles: [
      {
        context: '.',
        entry: 'browser/public/Terminal',
        source: 'src/browser/public/Terminal.ts',
        output: 'lib/xterm',
        library: { libraryTarget: 'umd' }
      }
    ]
  },
  {
    name: 'headless',
    fastPath: true,
    patch: 'headless-core.patch',
    compile: [{ target: 'es2021', emit: ['src/headless', 'src/common'] }],
    bundles: [
      {
        context: '.',
        entry: 'headless/public/Terminal',
        source: 'src/headless/public/Terminal.ts',
        output: 'headless/lib-headless/xterm-headless',
        library: { library: { type: 'commonjs' } }
      }
    ]
  },
  {
    name: 'addons',
    patch: 'addons-core.patch',
    compile: [
      {
        target: 'es2021',
        emit: [
          'src/browser',
          'src/common',
          ...es2021Addons.map((name) => `addons/addon-${name}/src`)
        ]
      },
      { target: 'es2017', emit: ['addons/addon-image/src'] },
      // Its published bundle names a licence file, which webpack takes from the comments.
      { target: 'es2017', emit: ['addons/addon-ligatures/src'], keepComments: true }
    ],
    bundles: ADDONS.map(({ name, entry, aliases, webpack, platform }) => ({
      context: `addons/addon-${name}`,
      entry,
      aliases,
      webpack,
      platform,
      source: `addons/addon-${name}/src/${entry}.ts`,
      output: `addons/addon-${name}/lib/addon-${name}`,
      library: { library: entry, libraryTarget: 'umd' }
    }))
  }
]

export const BUNDLE_FILES = VARIANTS.flatMap(({ bundles }) =>
  bundles.flatMap(({ output }) => [`${output}.js`, `${output}.mjs`])
)

/** Every generated directory, relative to the package. */
export const OUTPUT_DIRECTORIES = [
  'lib',
  'headless/lib-headless',
  'headless/source',
  'headless/typings',
  ...ADDONS.map(({ name }) => `addons/addon-${name}/lib`)
]
