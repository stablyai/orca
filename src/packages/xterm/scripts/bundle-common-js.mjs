import { join, resolve } from 'node:path'

export async function bundleCommonJs(stage, bundle, define) {
  const { default: webpack } = await import('webpack')
  const context = resolve(stage, bundle.context)

  // Mirrors upstream's webpack configs. Module numbers in the bundle hash the loader's path, so a
  // pass-through loader sits where upstream has source-map-loader.
  const config = {
    context,
    mode: 'production',
    devtool: false,
    entry: `./out/${bundle.entry}.js`,
    module: {
      rules: [
        { test: /\.js$/, use: ['source-map-loader'], enforce: 'pre', exclude: /node_modules/ }
      ]
    },
    resolveLoader: { modules: [join(stage, 'node_modules')] },
    externals: bundle.webpack?.externals,
    resolve: {
      fallback: bundle.webpack?.fallback,
      modules: ['./node_modules'],
      extensions: ['.js'],
      alias: Object.fromEntries(
        (bundle.aliases ?? []).map((name) => [name, join(stage, 'out', name)])
      )
    },
    plugins: [new webpack.DefinePlugin(define)],
    output: {
      path: resolve(stage, bundle.output, '..'),
      filename: `${bundle.output.split('/').at(-1)}.js`,
      globalObject: 'globalThis',
      ...bundle.library
    }
  }

  return new Promise((resolveBundle, reject) => {
    webpack(config, (error, stats) => {
      if (error || stats.hasErrors()) {
        const reason = error
          ? (error.stack ?? error.message)
          : stats.toString({ all: false, errors: true })
        reject(new Error(`xterm ${bundle.output}.js:\n${reason}`))
      } else {
        resolveBundle()
      }
    })
  })
}
