const ADDONS = [
  { name: 'image', entry: 'ImageAddon', aliases: ['common', 'browser', 'vs'] },
  { name: 'search', entry: 'SearchAddon', aliases: ['common', 'vs'] },
  { name: 'serialize', entry: 'SerializeAddon', aliases: ['common', 'browser'] },
  { name: 'webgl', entry: 'WebglAddon', aliases: ['common', 'browser', 'vs'] }
]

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
          ...ADDONS.filter(({ name }) => name !== 'image').map(
            ({ name }) => `addons/addon-${name}/src`
          )
        ]
      },
      { target: 'es2017', emit: ['addons/addon-image/src'] }
    ],
    bundles: ADDONS.map(({ name, entry, aliases }) => ({
      context: `addons/addon-${name}`,
      entry,
      aliases,
      source: `addons/addon-${name}/src/${entry}.ts`,
      tsconfig: `addons/addon-${name}/src/tsconfig.json`,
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
