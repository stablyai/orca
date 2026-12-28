import { join, resolve } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import webpack from 'webpack'

const { stage, bundle, define } = workerData
const context = resolve(stage, bundle.context)

// Mirrors upstream's webpack configs. Module numbers in the bundle hash the loader's path, so a
// pass-through loader sits where upstream has source-map-loader.
const config = {
  context,
  mode: 'production',
  devtool: false,
  entry: `./out/${bundle.entry}.js`,
  module: {
    rules: [{ test: /\.js$/, use: ['source-map-loader'], enforce: 'pre', exclude: /node_modules/ }]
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

webpack(config, (error, stats) => {
  parentPort.postMessage({
    error: error?.stack ?? (stats.hasErrors() ? stats.toString({ all: false, errors: true }) : null)
  })
})
